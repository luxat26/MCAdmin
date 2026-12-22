// =============================================================================
//  Google Sheets API klient, autentizace, retry logika a správa záložek
// =============================================================================
import fs from 'node:fs';
import { GoogleAuth } from 'google-auth-library';
import { config } from '../config.js';
import { DEFAULT_GRID_COLUMNS, DEFAULT_GRID_ROWS, gridColumnExpansion, gridRowExpansion } from '../domain/sheet-targets.js';

export const ACTOR = 'Google Sheets';
export const API = 'https://sheets.googleapis.com/v4/spreadsheets';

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

/** Nejdelší čekání na jednu odpověď Googlu; bez limitu by visící požadavek zablokoval frontu běhů (#370). */
export const SHEETS_REQUEST_TIMEOUT_MS = 60_000;

let authClient = null;
let lastJob = Promise.resolve();

/**
 * Runs jobs writing to Google Sheets strictly one after another (#370). A failed job does not stop the next ones.
 * @template T
 * @param {() => T | Promise<T>} job
 * @returns {Promise<T>} result of this very job
 */
export function enqueueSheetsJob(job) {
  const result = lastJob.then(job);
  lastJob = result.catch(() => {});
  return result;
}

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
 * Checks that usable service account credentials exist (inline JSON or key file) without exposing their content.
 * @returns {{ ok: boolean, reason: string | null }}
 */
export function checkServiceAccount() {
  if (config.serviceAccountJson) {
    return parseServiceAccountCredentials()
      ? { ok: true, reason: null }
      : { ok: false, reason: 'Neplatný JSON v GOOGLE_SERVICE_ACCOUNT_JSON' };
  }
  if (!fs.existsSync(config.serviceAccountFile)) {
    return { ok: false, reason: `Chybí JSON klíč service accountu (${config.serviceAccountFile})` };
  }
  try {
    JSON.parse(fs.readFileSync(config.serviceAccountFile, 'utf8'));
    return { ok: true, reason: null };
  } catch {
    // The parser error quotes a piece of the key file, so it must not reach messages or logs.
    return { ok: false, reason: `Neplatný JSON klíč service accountu (${config.serviceAccountFile})` };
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
  // GOOGLE_SHEET_ID už není povinné: každý ročník má vlastní tabulku (#230).
  return checkServiceAccount();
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

/** One attempt with a deadline that also covers fetching the access token; the late request is aborted. */
async function sendWithDeadline(c, request) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = Object.assign(new Error('Google včas neodpověděl'), { code: 'ETIMEDOUT' });
      authClient = null; // the client may be stuck waiting for its token
      controller.abort(error);
      reject(error);
    }, SHEETS_REQUEST_TIMEOUT_MS);
  });
  try {
    return await Promise.race([c.request({ ...request, signal: controller.signal }), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends an authenticated request to the Google Sheets API with transient-error retries.
 * @param {{ method?: string, url: string, data?: unknown }} [options={}]
 * @returns {Promise<any>}
 */
export async function requestSheetsApi({ method = 'GET', url, data } = {}) {
  try {
    const res = await executeWithSheetsRetry(async () => sendWithDeadline(await client(), { method, url, data }), { method });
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
 * Extracts the grid of a tab from its `sheets.properties` metadata.
 * @param {Record<string, any>} properties
 * @returns {{ sheetId: number, columnCount?: number, rowCount?: number }}
 */
export const gridOf = ({ sheetId, gridProperties } = {}) => ({
  sheetId, columnCount: gridProperties?.columnCount, rowCount: gridProperties?.rowCount,
});

/**
 * Ensures a tab with the given title exists in the given spreadsheet and returns its grid (#230).
 * @param {string} spreadsheetId
 * @param {string} tabTitle
 * @returns {Promise<{ sheetId: number, columnCount?: number, rowCount?: number }>}
 */
export async function ensureTabByName(spreadsheetId, tabTitle) {
  const meta = await requestSheetsApi({ method: 'GET', url: `${API}/${spreadsheetId}?fields=sheets.properties` });
  const found = meta.sheets?.find((s) => s.properties.title === tabTitle);
  if (found) return gridOf(found.properties);
  const r = await requestSheetsApi({
    method: 'POST',
    url: `${API}/${spreadsheetId}:batchUpdate`,
    data: {
      requests: [{ addSheet: { properties: { title: tabTitle, gridProperties: { frozenRowCount: 1 } } } }],
    },
  });
  return gridOf(r.replies[0].addSheet.properties);
}

/**
 * Rozšíří mřížku listu, aby šlo zapsat `neededColumns` sloupců a `neededRows` řádků (jinak „exceeds grid limits“, #230).
 * @param {string} spreadsheetId
 * @param {{ sheetId: number, columnCount?: number, rowCount?: number }} grid
 * @param {number} neededColumns
 * @param {number} [neededRows=0]
 * @returns {Promise<void>}
 */
export async function ensureGridColumns(spreadsheetId, grid, neededColumns, neededRows = 0) {
  const columns = gridColumnExpansion(grid, neededColumns);
  const rows = gridRowExpansion(grid, neededRows);
  if (!columns && !rows) return;
  await requestSheetsApi({ method: 'POST', url: `${API}/${spreadsheetId}:batchUpdate`, data: { requests: [columns, rows].filter(Boolean) } });
  if (columns) grid.columnCount = neededColumns;
  if (rows) grid.rowCount = neededRows;
}

/**
 * Replaces the whole content of a tab. Old cells are cleared only after the new values are written,
 * so a failed write never leaves the tab empty (#369).
 * @param {{ spreadsheetId: string, tabName: string, grid: { sheetId: number, columnCount?: number, rowCount?: number }, values: any[][] }} options
 * @returns {Promise<void>}
 */
export async function replaceTabValues({ spreadsheetId, tabName, grid, values }) {
  const width = values[0].length;
  await ensureGridColumns(spreadsheetId, grid, width, values.length);
  await requestSheetsApi({
    method: 'PUT',
    url: `${API}/${spreadsheetId}/values/${enc(q(tabName) + '!A1')}?valueInputOption=RAW`,
    data: { values },
  });
  const columnCount = grid.columnCount || DEFAULT_GRID_COLUMNS;
  const lastColumn = colLetter(columnCount - 1);
  const ranges = [];
  if ((grid.rowCount || DEFAULT_GRID_ROWS) > values.length) ranges.push(`${q(tabName)}!A${values.length + 1}:${lastColumn}`);
  if (columnCount > width) ranges.push(`${q(tabName)}!${colLetter(width)}1:${lastColumn}`);
  if (ranges.length) {
    await requestSheetsApi({ method: 'POST', url: `${API}/${spreadsheetId}/values:batchClear`, data: { ranges } });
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
    configured: checkServiceAccount().ok,
  };
}
