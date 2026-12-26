import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseEnv } from 'node:util';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const env = (k, d = '') => (process.env[k] ?? '').toString().trim() || d;
const resolvePath = (p) => (path.isAbsolute(p) ? p : path.join(ROOT, p));
const portStr = env('PORT', '3000');
const railwayDomain = env('RAILWAY_PUBLIC_DOMAIN');
const defaultBaseUrl = railwayDomain ? `https://${railwayDomain}` : `http://localhost:${portStr}`;

/**
 * Určí, zda má být synchronizace s Google Sheets vypnuta (explicitní env nebo localhost bez Railway domény).
 */
export function resolveDisableSheetsSync(rawDisable = '', railwayDomainStr = '') {
  const normalized = String(rawDisable ?? '').trim().toLowerCase();
  if (normalized === '1' || normalized === 'true') return true;
  if (normalized === '0' || normalized === 'false') return false;
  return !String(railwayDomainStr ?? '').trim();
}

/**
 * Skutečné e-maily smí odcházet jen z produkce na Railway; lokálně (a v testech) vždy jen simulace.
 * Railway proměnné nastavuje sám, lokálně ani v .env nejsou.
 */
export function isRealEmailAllowed() {
  return Boolean((process.env.RAILWAY_PUBLIC_DOMAIN || process.env.RAILWAY_ENVIRONMENT_NAME || '').trim());
}

/**
 * Produkční nasazení (Railway nebo produkční image) – tam nikdy neběží seed mazající data (#264).
 * @param {Record<string, string|undefined>} [e=process.env]
 */
export function isProductionEnvironment(e = process.env) {
  return Boolean(String(
    e.RAILWAY_PUBLIC_DOMAIN
    || e.RAILWAY_ENVIRONMENT_NAME
    || e.RAILWAY_ENVIRONMENT
    || e.RAILWAY_PROJECT_ID
    || e.RAILWAY_SERVICE_ID
    || ''
  ).trim()) || String(e.NODE_ENV || '').trim() === 'production';
}

/**
 * Express `trust proxy` (#268): na Railway 1 hop (edge proxy připojí IP klienta na konec X-Forwarded-For),
 * jinak `loopback` (lokální server a Cloudflare tunel). `TRUST_PROXY` přebíjí: číslo hopů, true/false nebo seznam podsítí.
 * @param {Record<string, string|undefined>} [e=process.env]
 * @returns {number|boolean|string}
 */
export function resolveTrustProxy(e = process.env) {
  const raw = String(e.TRUST_PROXY ?? '').trim();
  if (raw) {
    if (/^\d+$/.test(raw)) return Number(raw);
    if (raw.toLowerCase() === 'true') return true;
    if (raw.toLowerCase() === 'false') return false;
    return raw;
  }
  return String(e.RAILWAY_PUBLIC_DOMAIN || e.RAILWAY_ENVIRONMENT_NAME || '').trim() ? 1 : 'loopback';
}

/**
 * Seed při startu serveru: v produkci a v testech vždy vypnutý.
 * @param {Record<string, string|undefined>} [e=process.env]
 * @returns {{ autoSeedMinCount: number, seedDemoIfEmpty: boolean }}
 */
export function resolveStartupSeed(e = process.env) {
  if (isProductionEnvironment(e) || String(e.NODE_ENV || '').trim() === 'test') {
    return { autoSeedMinCount: 0, seedDemoIfEmpty: false };
  }
  return {
    autoSeedMinCount: Number(String(e.AUTO_SEED_MIN_COUNT || '').trim()) || 0,
    seedDemoIfEmpty: String(e.SEED_DEMO_IF_EMPTY || '').trim() === '1',
  };
}

const startupSeed = resolveStartupSeed();

/** Delší prodlevu než 2^31-1 ms by setInterval spustil hned a bez pauzy (#371). */
const MAX_INTERVAL_SECONDS = Math.floor((2 ** 31 - 1) / 1000);

/** Hodina denní zálohy: celé číslo 0–23, jinak 3. */
function resolveBackupHour(raw) {
  const hour = Number(raw);
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : 3;
}

/** Stáří mazaných záloh ve dnech; 0, záporná nebo nečitelná hodnota = nic nemazat. */
function resolveRetentionDays(raw) {
  const days = Number(raw);
  return days >= 1 ? days : 0;
}

/** Perioda synchronizace: nečíselná hodnota 60 s, jinak nejméně 10 s. */
function resolveSyncInterval(raw) {
  const seconds = Number(raw);
  return Number.isFinite(seconds) ? Math.min(Math.max(10, seconds), MAX_INTERVAL_SECONDS) : 60;
}

export const config = {
  port: Number(portStr),
  baseUrl: env('BASE_URL', defaultBaseUrl).replace(/\/$/, ''),
  eventName: env('EVENT_NAME', 'Registrace na akci 2026'),

  dataDir: resolvePath(env('DATA_DIR', 'data')),
  backupDir: resolvePath(env('BACKUP_DIR', 'backups')),
  backupHour: resolveBackupHour(env('BACKUP_HOUR', '3')),
  backupRetentionDays: resolveRetentionDays(env('BACKUP_RETENTION_DAYS', '30')),
  dbPath: env('DB_PATH') ? (env('DB_PATH') === ':memory:' ? ':memory:' : resolvePath(env('DB_PATH'))) : resolvePath(path.join(env('DATA_DIR', 'data'), 'app.db')),
  disableSheetsSync: resolveDisableSheetsSync(process.env.DISABLE_SHEETS_SYNC, railwayDomain),
  seedDemoIfEmpty: startupSeed.seedDemoIfEmpty,
  autoSeedMinCount: startupSeed.autoSeedMinCount,

  // Google přihlášení (OAuth)
  googleClientId: env('GOOGLE_CLIENT_ID'),
  googleClientSecret: env('GOOGLE_CLIENT_SECRET'),
  superadminEmails: env('SUPERADMIN_EMAILS')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  allowDevLogin: env('ALLOW_DEV_LOGIN') === '1',

  // Google Sheets (service account)
  serviceAccountFile: resolvePath(env('GOOGLE_SERVICE_ACCOUNT_FILE', 'credentials/service-account.json')),
  serviceAccountJson: env('GOOGLE_SERVICE_ACCOUNT_JSON'),
  sheetId: env('GOOGLE_SHEET_ID'),
  sheetTab: env('GOOGLE_SHEET_TAB', 'Registrace'),
  syncIntervalSeconds: resolveSyncInterval(env('SYNC_INTERVAL_SECONDS', '60')),
  ticketsApiToken: env('TICKETS_API_TOKEN'),
};

export const googleLoginConfigured = () => Boolean(config.googleClientId && config.googleClientSecret);

/** Řídicí znaky a oddělovače řádků – nepatří do .env ani do hlaviček e-mailu (#366). */
export const hasControlChars = (text) => /[\p{Cc}\u2028\u2029]/u.test(text);

export const ENV_VALUE_REFUSED = 'ENV_VALUE_REFUSED';

/**
 * Zapíše hodnotu tak, aby ji `process.loadEnvFile()` přečetl beze změny (uvozovky jen když jsou potřeba).
 * Co zapsat nejde, odmítne; chyba nikdy neobsahuje samotnou hodnotu.
 */
function formatEnvValue(key, value) {
  const refuse = (reason) => Object.assign(new Error(`Hodnotu nelze uložit do .env (${reason}).`), { code: ENV_VALUE_REFUSED });
  if (!/^[A-Z0-9_]+$/.test(key)) throw refuse('neplatný název proměnné');
  if (!['string', 'number', 'boolean', 'undefined'].includes(typeof value) && value !== null) throw refuse(`${key}: neplatný typ`);
  const text = String(value ?? '');
  if (hasControlChars(text)) throw refuse(`${key}: nepovolené znaky`);
  const quoted = ['"', "'", '`'].map((q) => `${q}${text}${q}`);
  const candidates = /^["'`]/.test(text) ? quoted : [text, ...quoted];
  const written = candidates.find((c) => parseEnv(`${key}=${c}\n`)[key] === text);
  if (written === undefined) throw refuse(`${key}: nepodporovaná kombinace znaků # a uvozovek`);
  return written;
}

/**
 * Ověří všechny hodnoty a vrátí je ve tvaru pro .env; při jediné chybné vyhodí chybu `ENV_VALUE_REFUSED`.
 * @param {Record<string, unknown>} updates
 * @returns {Map<string, string>}
 */
export function formatEnvUpdates(updates) {
  return new Map(Object.entries(updates).map(([key, val]) => [key, formatEnvValue(key, val)]));
}

/**
 * Trvale zapíše zadané proměnné do souboru .env a aktualizuje process.env v paměti.
 * Hodnoty ověří předem – při chybě se nezmění soubor ani process.env.
 */
export function updateEnvFile(updates = {}, customEnvPath = null) {
  const formatted = formatEnvUpdates(updates);
  const envPath = customEnvPath || path.join(ROOT, '.env');
  let content = '';
  if (fs.existsSync(envPath)) {
    content = fs.readFileSync(envPath, 'utf8');
  }

  const lines = content.split(/\r?\n/);
  const remainingKeys = new Set(Object.keys(updates));

  const updatedLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) return line;
    const key = line.slice(0, eqIdx).trim();
    if (formatted.has(key)) {
      remainingKeys.delete(key);
      return `${key}=${formatted.get(key)}`;
    }
    return line;
  });

  if (remainingKeys.size > 0) {
    if (updatedLines.length && updatedLines[updatedLines.length - 1].trim() !== '') {
      updatedLines.push('');
    }
    updatedLines.push('# SMTP a e-mailové nastavení (uloženo z administrace)');
    for (const key of remainingKeys) {
      updatedLines.push(`${key}=${formatted.get(key)}`);
    }
  }

  // Ostatní proměnné musí zůstat beze změny (např. při víceřádkové hodnotě v uvozovkách).
  const nextContent = updatedLines.join('\n') + '\n';
  const expected = { ...parseEnv(content) };
  for (const [key, val] of Object.entries(updates)) expected[key] = String(val ?? '');
  if (!isDeepStrictEqual({ ...parseEnv(nextContent) }, expected)) {
    throw new Error('Soubor .env nelze bezpečně upravit – zápis by změnil jiné proměnné.');
  }
  fs.writeFileSync(envPath, nextContent, 'utf8');

  for (const [key, val] of Object.entries(updates)) {
    if (val !== undefined && val !== null) {
      process.env[key] = String(val);
    }
  }
}
