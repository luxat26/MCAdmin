import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PID = process.pid;
const DB_PATH = path.join(ROOT, 'data', `test-runner-${PID}.db`);
const BACKUP_DIR = path.join(ROOT, 'data', `test-backups-${PID}`);
const REPORTER_URL = pathToFileURL(path.join(ROOT, 'scripts', 'compact-test-reporter.js')).href;
const TICKETS_API_TOKEN = 'test-tickets-api-token-0123456789abcdef';
const PROGRAM_API_TOKEN = 'test-program-api-token-0123456789abcdef';

/**
 * Checks whether a process with the given PID is still running.
 * @param {number} pid
 * @returns {boolean}
 */
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/**
 * Removes orphaned test runner databases and backup directories belonging to dead PIDs.
 * @param {string} dataDir
 */
function cleanupStaleTestArtifacts(dataDir) {
  if (!fs.existsSync(dataDir)) return;
  for (const entry of fs.readdirSync(dataDir, { withFileTypes: true })) {
    const fullPath = path.join(dataDir, entry.name);
    if (entry.isFile() && /^test-runner\.db(?:-wal|-shm)?$/.test(entry.name)) {
      try { fs.rmSync(fullPath, { force: true }); } catch {}
      continue;
    }
    if (entry.isDirectory() && entry.name === 'test-backups') {
      try { fs.rmSync(fullPath, { recursive: true, force: true }); } catch {}
      continue;
    }
    const dbMatch = entry.isFile() && entry.name.match(/^test-runner-(\d+)\.db(?:-wal|-shm)?$/);
    if (dbMatch) {
      const oldPid = Number(dbMatch[1]);
      if (oldPid !== PID && !isPidAlive(oldPid)) {
        try { fs.rmSync(fullPath, { force: true }); } catch {}
      }
      continue;
    }
    const backupMatch = entry.isDirectory() && entry.name.match(/^test-backups-(\d+)$/);
    if (backupMatch) {
      const oldPid = Number(backupMatch[1]);
      if (oldPid !== PID && !isPidAlive(oldPid)) {
        try { fs.rmSync(fullPath, { recursive: true, force: true }); } catch {}
      }
    }
  }
}

/**
 * Allocates an ephemeral free TCP port from the OS unless TEST_PORT is explicitly set.
 * @returns {Promise<string>}
 */
async function allocateTestPort() {
  if (process.env.TEST_PORT && Number(process.env.TEST_PORT) > 0) {
    return String(Number(process.env.TEST_PORT));
  }
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '0.0.0.0', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((closeErr) => {
        if (closeErr) return reject(closeErr);
        if (!port) return reject(new Error('Nepodařilo se alokovat volný port pro testovací server.'));
        resolve(String(port));
      });
    });
  });
}

/**
 * Safely deletes temporary SQLite files with retries for Windows file locks.
 * @param {string} targetDbPath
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
 * Terminates the test server process and its child tree (taskkill on Windows).
 * @param {import('node:child_process').ChildProcess | null} proc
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
      // ignore error if process already terminated
    }
  }
}

/**
 * Polls /api/config until the test server accepts connections.
 * @param {string} baseUrl
 * @param {import('node:child_process').ChildProcess} proc
 * @param {() => string} getLogs
 * @param {number} [maxWaitMs=10000]
 */
async function waitForServer(baseUrl, proc, getLogs, maxWaitMs = 10000) {
  const started = Date.now();
  while (Date.now() - started < maxWaitMs) {
    if (proc.exitCode !== null) {
      const tail = getLogs().trim().split(/\r?\n/).slice(-10).join('\n');
      throw new Error(`Testovací server se neočekávaně ukončil s kódem ${proc.exitCode}${tail ? `\n${tail}` : ''}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/config`);
      if (res.status === 200) return;
    } catch {
      // Server not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const tail = getLogs().trim().split(/\r?\n/).slice(-10).join('\n');
  throw new Error(`Testovací server nenaběhl do ${maxWaitMs} ms na adrese ${baseUrl}${tail ? `\n${tail}` : ''}`);
}

/**
 * Seeds default fixture users and form layout in the isolated test SQLite database.
 * @param {string} targetDbPath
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
 * Recursively collects all *.test.js files in deterministic sorted order.
 * @param {string} dir
 * @returns {string[]}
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
  const dataDir = path.join(ROOT, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  cleanupStaleTestArtifacts(dataDir);
  await cleanupDbFiles(DB_PATH);

  let serverProc = null;
  let testProc = null;
  let exitCode = 1;

  const onSignal = () => {
    stopProcess(testProc);
    stopProcess(serverProc);
    cleanupDbFiles(DB_PATH).finally(() => {
      try { fs.rmSync(BACKUP_DIR, { recursive: true, force: true }); } catch {}
      process.exit(130);
    });
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  try {
    const port = await allocateTestPort();
    const testBaseUrl = `http://127.0.0.1:${port}`;
    const testEnv = {
      ...process.env,
      PORT: port,
      DB_PATH,
      BACKUP_DIR,
      DISABLE_SHEETS_SYNC: '1',
      ALLOW_DEV_LOGIN: '1',
      TICKETS_API_TOKEN,
      PROGRAM_API_TOKEN,
      TEST_BASE_URL: testBaseUrl,
      NODE_ENV: 'test',
    };
    Object.assign(process.env, {
      PORT: port,
      DB_PATH,
      BACKUP_DIR,
      DISABLE_SHEETS_SYNC: '1',
      ALLOW_DEV_LOGIN: '1',
      TICKETS_API_TOKEN,
      PROGRAM_API_TOKEN,
      TEST_BASE_URL: testBaseUrl,
      NODE_ENV: 'test',
    });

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

    await waitForServer(testBaseUrl, serverProc, () => serverLogs);
    await setupFixtures(DB_PATH);

    const cliArgs = process.argv.slice(2);
    const isVerbose = cliArgs.includes('--verbose') || process.env.VERBOSE_TESTS === '1';
    const hasCustomReporter = cliArgs.some((a) => a === '--test-reporter' || a.startsWith('--test-reporter='));
    const filteredArgs = cliArgs.filter((a) => a !== '--verbose');
    const userFiles = filteredArgs.filter((a) => a.endsWith('.test.js'));
    const userFlags = filteredArgs.filter((a) => !a.endsWith('.test.js'));
    const allFoundFiles = findTestFiles(path.join(ROOT, 'test'));
    const targetFiles = userFiles.length > 0 ? userFiles : allFoundFiles;

    const reporterFlags = isVerbose || hasCustomReporter
      ? []
      : [`--test-reporter=${REPORTER_URL}`, '--test-reporter-destination=stdout'];

    const testArgs = [
      '--disable-warning=ExperimentalWarning',
      '--test',
      '--test-concurrency=1',
      ...reporterFlags,
      ...userFlags,
      ...targetFiles,
    ];

    // Must stay async: a blocked event loop stops draining the server's output pipe and the server hangs once it fills up.
    testProc = spawn(process.execPath, testArgs, {
      cwd: ROOT,
      env: testEnv,
      stdio: 'inherit',
    });
    exitCode = await new Promise((resolve, reject) => {
      testProc.on('error', reject);
      testProc.on('exit', (code) => resolve(code ?? 1));
    });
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
