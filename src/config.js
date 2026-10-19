import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const env = (k, d = '') => (process.env[k] ?? d).toString().trim();
const resolvePath = (p) => (path.isAbsolute(p) ? p : path.join(ROOT, p));

export const config = {
  port: Number(env('PORT', '3000')),
  baseUrl: env('BASE_URL', `http://localhost:${env('PORT', '3000')}`).replace(/\/$/, ''),
  eventName: env('EVENT_NAME', 'Registrace na akci 2026'),

  dataDir: resolvePath(env('DATA_DIR', 'data')),
  backupDir: resolvePath(env('BACKUP_DIR', 'backups')),
  backupHour: Number(env('BACKUP_HOUR', '3')),
  backupRetentionDays: Number(env('BACKUP_RETENTION_DAYS', '30')),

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
  sheetId: env('GOOGLE_SHEET_ID'),
  sheetTab: env('GOOGLE_SHEET_TAB', 'Registrace'),
  syncIntervalSeconds: Math.max(10, Number(env('SYNC_INTERVAL_SECONDS', '15'))),
};

export const googleLoginConfigured = () => Boolean(config.googleClientId && config.googleClientSecret);
