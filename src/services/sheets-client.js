// =============================================================================
//  Google Sheets API klient, autentizace, retry logika a správa záložek
// =============================================================================
import fs from 'node:fs';
import { GoogleAuth } from 'google-auth-library';
import { config } from '../config.js';
import { COLUMNS } from '../fields.js';

export const ACTOR = 'Google Sheets';
export const API = 'https://sheets.googleapis.com/v4/spreadsheets';

/**
 * Returns the canonical column header row for Google Sheets main tabs.
 * @returns {string[]}
 */
export const getHeaders = () => ['ID', ...COLUMNS.map((c) => c.label)];

/**
 * Quotes a Google Sheets tab name for A1 range notation.
 * @param {string} s
 * @returns {string}
 */
export const q = (s) => `'${s.replace(/'/g, "''")}'`;

/**
 * Converts a 0-based column index to its Excel/Sheets column letter (A, B, ..., AA).
 * @param {number} i
 * @returns {string}
 */
export const colLetter = (i) => {
  let s = '';
  for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
};

export const enc = encodeURIComponent;

let authClient = null;

const TRANSIENT_SAFE_STATUSES = new Set([429, 500, 502, 503, 504]);
const TRANSIENT_SAFE_API_STATUSES = new Set(['UNAVAILABLE', 'RESOURCE_EXHAUSTED', 'INTERNAL', 'DEADLINE_EXCEEDED']);
const TRANSIENT_SAFE_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'ECONNREFUSED',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
]);
const TRANSIENT_MUTATING_STATUSES = new Set([429, 502, 503]);
const TRANSIENT_MUTATING_API_STATUSES = new Set(['UNAVAILABLE', 'RESOURCE_EXHAUSTED']);
const TRANSIENT_MUTATING_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

/**
 * Parses inline Google service account credentials (raw JSON or base64).
 * @returns {Record<string, any> | null}
 */
export function parseServiceAccountCredentials() {
  const raw = config.serviceAccountJson;
  if (!raw) return null;
  try {
    const trimmed = raw.trim();
    if (trimmed.startsWith('{')) return JSON.parse(trimmed);
    return JSON.parse(Buffer.from(trimmed, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * Checks whether Google Sheets synchronization is enabled and properly configured.
 * @returns {{ ok: boolean, reason: string | null }}
 */
export function checkSheetsConfig() {
  if (config.disableSheetsSync) {
    const isLocalDefault = !process.env.DISABLE_SHEETS_SYNC && !process.env.RAILWAY_PUBLIC_DOMAIN;
    return {
      ok: false,
      reason: isLocalDefault
        ? 'Synchronizace je na localhostu ve výchozím stavu vypnutá (pro zapnutí nastavte DISABLE_SHEETS_SYNC=0)'
        : 'Synchronizace vypnuta (DISABLE_SHEETS_SYNC)',
    };
  }
  if (!config.sheetId) return { ok: false, reason: 'Chybí GOOGLE_SHEET_ID v souboru .env' };
  if (config.serviceAccountJson) {
    return parseServiceAccountCredentials()
      ? { ok: true, reason: null }
      : { ok: false, reason: 'Neplatný JSON v GOOGLE_SERVICE_ACCOUNT_JSON' };
  }
  if (!fs.existsSync(config.serviceAccountFile)) {
    return { ok: false, reason: `Chybí JSON klíč service accountu (${config.serviceAccountFile})` };
  }
  return { ok: true, reason: null };
}

/**
 * Returns the configured Google service account email address, or null if unavailable.
 * @returns {string | null}
 */
export function serviceAccountEmail() {
  const inlineCreds = parseServiceAccountCredentials();
  if (inlineCreds?.client_email) return inlineCreds.client_email;
  try {
    return JSON.parse(fs.readFileSync(config.serviceAccountFile, 'utf8')).client_email ?? null;
  } catch {
    return null;
  }
}

/**
 * Returns a cached authenticated GoogleAuth client for the Sheets API.
 * @returns {Promise<any>}
 */
export async function client() {
  if (!authClient) {
    const inlineCreds = parseServiceAccountCredentials();
    const auth = inlineCreds
      ? new GoogleAuth({ credentials: inlineCreds, scopes: ['https://www.googleapis.com/auth/spreadsheets'] })
      : new GoogleAuth({ keyFile: config.serviceAccountFile, scopes: ['https://www.googleapis.com/auth/spreadsheets'] });
    authClient = await auth.getClient();
  }
  return authClient;
}

/**
 * Determines whether a Google Sheets API or network error is transient and safe to retry.
 * @param {unknown} err
 * @param {string} [method='GET']
 * @returns {boolean}
 */
export function isTransientSheetsError(err, method = 'GET') {
  const status = Number(err?.response?.status ?? err?.status ?? 0) || null;
  const apiStatus = String(err?.response?.data?.error?.status || '').toUpperCase();
  const code = String(err?.code || err?.cause?.code || '').toUpperCase();
  const upperMethod = String(method || 'GET').toUpperCase();

  if (upperMethod === 'GET' || upperMethod === 'PUT') {
    return (
      TRANSIENT_SAFE_STATUSES.has(status) ||
      TRANSIENT_SAFE_API_STATUSES.has(apiStatus) ||
      TRANSIENT_SAFE_CODES.has(code)
    );
  }

  return (
    TRANSIENT_MUTATING_STATUSES.has(status) ||
    TRANSIENT_MUTATING_API_STATUSES.has(apiStatus) ||
    TRANSIENT_MUTATING_CODES.has(code)
  );
}

/**
 * Executes an async Google Sheets operation with bounded exponential-backoff retries on transient errors.
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{
 *   method?: string,
 *   retryDelays?: number[],
 *   sleep?: (ms: number) => Promise<void>
 * }} [options={}]
 * @returns {Promise<T>}
 */
export async function executeWithSheetsRetry(
  fn,
  {
    method = 'GET',
    retryDelays = [500, 1500, 3500],
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  } = {}
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt < retryDelays.length && isTransientSheetsError(err, method)) {
        if (retryDelays[attempt] > 0) await sleep(retryDelays[attempt]);
        continue;
      }
      throw err;
    }
  }
}

/**
 * Sends an authenticated request to the Google Sheets API with transient-error retries.
 * @param {{ method?: string, url: string, data?: unknown }} [options={}]
 * @returns {Promise<any>}
 */
export async function requestSheetsApi({ method = 'GET', url, data } = {}) {
  const c = await client();
  try {
    const res = await executeWithSheetsRetry(() => c.request({ method, url, data }), { method });
    return res.data;
  } catch (e) {
    const msg = e?.response?.data?.error?.message || e.message;
    const wrapped = new Error(`Google Sheets API: ${msg}`);
    wrapped.statusCode = Number(e?.response?.status ?? e?.status ?? 0) || null;
    wrapped.isTransient = isTransientSheetsError(e, method);
    throw wrapped;
  }
}

/**
 * Ensures a tab with the given title exists in the primary Google Sheet and returns its sheetId.
 * @param {string} tabTitle
 * @returns {Promise<number>}
 */
export async function ensureTabByName(tabTitle) {
  const meta = await requestSheetsApi({ method: 'GET', url: `${API}/${config.sheetId}?fields=sheets.properties` });
  const found = meta.sheets?.find((s) => s.properties.title === tabTitle);
  if (found) return found.properties.sheetId;
  const r = await requestSheetsApi({
    method: 'POST',
    url: `${API}/${config.sheetId}:batchUpdate`,
    data: {
      requests: [{ addSheet: { properties: { title: tabTitle, gridProperties: { frozenRowCount: 1 } } } }],
    },
  });
  return r.replies[0].addSheet.properties.sheetId;
}

/**
 * Ensures a custom form tab exists in the primary Google Sheet and initializes its header row if newly created.
 * @param {string} tabTitle
 * @returns {Promise<{ ok: boolean, reason?: string, error?: string }>}
 */
export async function ensureCustomTab(tabTitle) {
  if (!checkSheetsConfig().ok) return { ok: false, reason: 'Google Sheets není nakonfigurováno.' };
  try {
    const headers = getHeaders();
    const meta = await requestSheetsApi({ method: 'GET', url: `${API}/${config.sheetId}?fields=sheets.properties` });
    const found = meta.sheets?.find((s) => s.properties.title === tabTitle);
    if (!found) {
      await requestSheetsApi({
        method: 'POST',
        url: `${API}/${config.sheetId}:batchUpdate`,
        data: {
          requests: [{ addSheet: { properties: { title: tabTitle, gridProperties: { frozenRowCount: 1 } } } }],
        },
      });
      const range = `${q(tabTitle)}!A1:${colLetter(headers.length - 1)}1`;
      await requestSheetsApi({
        method: 'PUT',
        url: `${API}/${config.sheetId}/values/${enc(range)}?valueInputOption=RAW`,
        data: {
          range,
          values: [headers],
        },
      });
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/**
 * Returns default Google Sheet export settings for the admin UI modal.
 * @returns {{ defaultSheetUrl: string, serviceAccountEmail: string | null, configured: boolean }}
 */
export function getExportSheetDefaults() {
  return {
    defaultSheetUrl: config.sheetId ? `https://docs.google.com/spreadsheets/d/${config.sheetId}/edit` : '',
    serviceAccountEmail: serviceAccountEmail(),
    configured: fs.existsSync(config.serviceAccountFile),
  };
}
