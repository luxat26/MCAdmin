// =============================================================================
//  Jednosměrná synchronizace MCAdmin DB -> Google Sheets
//
//  Pravidla:
//   1. MCAdmin (SQLite DB) je jediný zdroj pravdy – Sheets nikdy nemění DB.
//   2. Klíč řádku = sloupec "ID".
//   3. Změny z webu se pushují po změně (debounce 3 s) i periodicky na pozadí.
//   4. Ruční úpravy, přidané nebo smazané řádky v Google Sheets jsou při dalším
//      běhu přepsány/obnoveny podle aktuální databáze MCAdmin (vlastní extra
//      sloupce přidané uživatelem v hlavičce Sheets zůstávají nedotčeny).
// =============================================================================
import fs from 'node:fs';
import { GoogleAuth } from 'google-auth-library';
import { config } from './config.js';
import { db, audit, allRegistrations, allForms, kvGet, kvSet, getSheetsSyncRevision, bumpSheetsSyncRevision } from './db.js';
import { insertServiceLog } from './db/repos/service-log.repo.js';
import { COLUMNS, COLUMN_BY_KEY } from './fields.js';
import { fold, nowLocal } from './validate.js';
import { matchesColumnFilter } from './domain/column-filters.js';

const ACTOR = 'Google Sheets';
const API = 'https://sheets.googleapis.com/v4/spreadsheets';
const getHeaders = () => ['ID', ...COLUMNS.map((c) => c.label)];

let authClient = null;
let running = false;
let rerun = false;
let rerunForce = false;
let debounceTimer = null;
let syncStartupTimer = null;
let syncIntervalTimer = null;
let consecutiveTransientErrors = 0;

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

export function sheetsStatus() {
  const configured = isConfigured();
  const syncStatus = kvGet('sync_status', {});
  return {
    configured: configured.ok,
    reason: configured.reason,
    sheetUrl: config.sheetId ? `https://docs.google.com/spreadsheets/d/${config.sheetId}/edit` : null,
    tab: config.sheetTab,
    intervalSeconds: config.syncIntervalSeconds,
    serviceAccountEmail: serviceAccountEmail(),
    running,
    ...syncStatus,
    dirty: getSheetsSyncRevision() > (Number(syncStatus.lastSyncedRev) || 0),
  };
}

function parseServiceAccountCredentials() {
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

function isConfigured() {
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
  if (!fs.existsSync(config.serviceAccountFile))
    return { ok: false, reason: `Chybí JSON klíč service accountu (${config.serviceAccountFile})` };
  return { ok: true, reason: null };
}

function serviceAccountEmail() {
  const inlineCreds = parseServiceAccountCredentials();
  if (inlineCreds?.client_email) return inlineCreds.client_email;
  try {
    return JSON.parse(fs.readFileSync(config.serviceAccountFile, 'utf8')).client_email ?? null;
  } catch {
    return null;
  }
}

async function client() {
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

async function api(method, url, data) {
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

const q = (s) => `'${s.replace(/'/g, "''")}'`;
const colLetter = (i) => {
  let s = '';
  for (i += 1; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
};
const enc = encodeURIComponent;

async function ensureTabByName(tabTitle) {
  const meta = await api('GET', `${API}/${config.sheetId}?fields=sheets.properties`);
  const found = meta.sheets?.find((s) => s.properties.title === tabTitle);
  if (found) return found.properties.sheetId;
  const r = await api('POST', `${API}/${config.sheetId}:batchUpdate`, {
    requests: [{ addSheet: { properties: { title: tabTitle, gridProperties: { frozenRowCount: 1 } } } }],
  });
  return r.replies[0].addSheet.properties.sheetId;
}

export async function ensureCustomTab(tabTitle) {
  if (!isConfigured().ok) return { ok: false, reason: 'Google Sheets není nakonfigurováno.' };
  try {
    const headers = getHeaders();
    const meta = await api('GET', `${API}/${config.sheetId}?fields=sheets.properties`);
    const found = meta.sheets?.find((s) => s.properties.title === tabTitle);
    if (!found) {
      await api('POST', `${API}/${config.sheetId}:batchUpdate`, {
        requests: [{ addSheet: { properties: { title: tabTitle, gridProperties: { frozenRowCount: 1 } } } }],
      });
      const range = `${q(tabTitle)}!A1:${colLetter(headers.length - 1)}1`;
      await api('PUT', `${API}/${config.sheetId}/values/${enc(range)}?valueInputOption=RAW`, {
        range,
        values: [headers],
      });
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

const rowValues = (rec, colIdx, width) => {
  const arr = new Array(width).fill('');
  arr[colIdx.ID] = String(rec.seq_id || rec.id);
  for (const c of COLUMNS) if (colIdx[c.key] !== undefined) arr[colIdx[c.key]] = rec[c.key] ?? '';
  return arr;
};

/** Naplánuje sync brzy po změně na webu (sloučí víc změn do jednoho běhu). */
export function requestSync(delayMs = 3000) {
  bumpSheetsSyncRevision();
  if (!isConfigured().ok) return;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => runSync({ force: false }).catch(() => {}), delayMs);
}

export function startSyncScheduler() {
  const tick = () => runSync({ force: false }).catch(() => {});
  clearTimeout(syncStartupTimer);
  clearInterval(syncIntervalTimer);
  syncStartupTimer = setTimeout(tick, 2000);
  syncIntervalTimer = setInterval(tick, config.syncIntervalSeconds * 1000);
  syncIntervalTimer.unref?.();
}

/**
 * Stops all scheduled and debounced Google Sheets sync timers.
 * @returns {void}
 */
export function stopSyncScheduler() {
  clearTimeout(debounceTimer);
  clearTimeout(syncStartupTimer);
  clearInterval(syncIntervalTimer);
  debounceTimer = null;
  syncStartupTimer = null;
  syncIntervalTimer = null;
}

/**
 * Sestaví čistý plán jednosměrné synchronizace (MCAdmin DB -> Google Sheets) pro jeden hlavní list.
 * Nikdy nemění databázi ani uživatelem přidané vlastní sloupce mimo schéma MCAdmin.
 */
export function planOneWayTabSync({
  header = [],
  rows = [],
  formRecs = [],
  columns = COLUMNS,
  deletedSeqSet = new Set(),
  deletedGlobalIds = new Set(),
  isPrimaryForm = true,
  tabName = config.sheetTab,
} = {}) {
  const nextHeader = (header || []).map((h) => String(h ?? '').trim());
  const expectedHeaders = ['ID', ...columns.map((c) => c.label)];
  const cellWrites = [];
  const missing = expectedHeaders.filter((h) => !nextHeader.includes(h));
  if (missing.length) {
    const start = nextHeader.length;
    missing.forEach((h, i) => {
      nextHeader[start + i] = h;
    });
    cellWrites.push({ range: `${q(tabName)}!${colLetter(start)}1`, values: [missing] });
  }

  const colIdx = { ID: nextHeader.indexOf('ID') };
  for (const c of columns) {
    const idx = nextHeader.indexOf(c.label);
    if (idx >= 0) colIdx[c.key] = idx;
  }
  const width = nextHeader.length;

  const recsBySeq = new Map(formRecs.map((r) => [Number(r.seq_id || r.id), r]));
  const seenSeq = new Set();
  const rowsToDelete = [];
  const toAppend = [];
  let toSheets = 0;

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i] ?? [];
    const rowNum = i + 1;
    if (row.every((v) => String(v ?? '').trim() === '')) continue;

    const cell = (key) => (colIdx[key] !== undefined && colIdx[key] >= 0 ? String(row[colIdx[key]] ?? '').trim() : '');
    const idRaw = cell('ID');
    const seqId = /^\d+$/.test(idRaw) ? Number(idRaw) : NaN;

    if (
      idRaw === '' ||
      Number.isNaN(seqId) ||
      deletedSeqSet.has(seqId) ||
      (isPrimaryForm && deletedGlobalIds.has(seqId)) ||
      !recsBySeq.has(seqId) ||
      seenSeq.has(seqId)
    ) {
      rowsToDelete.push(i);
      continue;
    }

    const rec = recsBySeq.get(seqId);
    seenSeq.add(seqId);
    for (const c of columns) {
      const dbVal = String(rec[c.key] ?? '');
      if (colIdx[c.key] === undefined) continue;
      if (cell(c.key) !== dbVal) {
        cellWrites.push({ range: `${q(tabName)}!${colLetter(colIdx[c.key])}${rowNum}`, values: [[dbVal]] });
        toSheets++;
      }
    }
  }

  for (const rec of recsBySeq.values()) {
    const seqId = Number(rec.seq_id || rec.id);
    if (seenSeq.has(seqId)) continue;
    const arr = new Array(width).fill('');
    if (colIdx.ID >= 0) arr[colIdx.ID] = String(seqId);
    for (const c of columns) {
      if (colIdx[c.key] !== undefined) arr[colIdx[c.key]] = rec[c.key] ?? '';
    }
    toAppend.push(arr);
  }

  return {
    header: nextHeader,
    cellWrites,
    rowsToDelete,
    toAppend,
    statsDelta: {
      toSheets,
      appended: toAppend.length,
      deletedRows: rowsToDelete.length,
    },
  };
}

/** Jednosměrně promítne jeden formulář (databázi) do jeho dedikovaného listu v Google Sheets. */
async function syncFormTab(form, deletedGlobalIds, stats) {
  const tabName = (form.id === 1 ? (form.sheet_tab || config.sheetTab) : form.sheet_tab) || config.sheetTab;
  const sheetId = await ensureTabByName(tabName);
  const read = await api('GET', `${API}/${config.sheetId}/values/${enc(q(tabName))}?valueRenderOption=FORMATTED_VALUE`);
  const rows = read.values ?? [];

  const formRecs = allRegistrations(form.id);
  const deletedSeqSet = new Set(kvGet(`deleted_seq_form_${form.id}`, []).map(Number));

  const plan = planOneWayTabSync({
    header: rows[0] ?? [],
    rows,
    formRecs,
    columns: COLUMNS,
    deletedSeqSet,
    deletedGlobalIds,
    isPrimaryForm: form.id === 1,
    tabName,
  });

  stats.toSheets += plan.statsDelta.toSheets;
  stats.appended += plan.statsDelta.appended;

  // ---- zápisy do Sheets pro tento list: buňky -> mazání řádků -> přidání řádků ----
  for (let i = 0; i < plan.cellWrites.length; i += 500) {
    await api('POST', `${API}/${config.sheetId}/values:batchUpdate`, {
      valueInputOption: 'RAW',
      data: plan.cellWrites.slice(i, i + 500),
    });
  }
  if (plan.rowsToDelete.length) {
    const requests = [...plan.rowsToDelete]
      .sort((a, b) => b - a)
      .map((idx) => ({ deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: idx, endIndex: idx + 1 } } }));
    await api('POST', `${API}/${config.sheetId}:batchUpdate`, { requests });
    stats.deletedRows += plan.rowsToDelete.length;
  }
  if (plan.toAppend.length) {
    await api(
      'POST',
      `${API}/${config.sheetId}/values/${enc(q(tabName) + '!A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      { values: plan.toAppend }
    );
  }
}

/** Ověří, zda daný řádek z DB odpovídá filtrům a vyhledávání pohledu. */
export function matchesViewFilters(r, filters = {}, q = '') {
  for (const [key, f] of Object.entries(filters)) {
    if (!f) continue;
    if (key.startsWith('_')) continue;
    if (!matchesColumnFilter(r, key, f)) return false;
  }

  const qtext = String(q ?? '').trim();
  if (qtext) {
    const needle = fold(qtext);
    const matchesQ =
      String(r.seq_id || r.id) === qtext ||
      COLUMNS.some((c) => fold(r[c.key] || '').includes(needle));
    if (!matchesQ) return false;
  }
  return true;
}

/** Vyhodnotí aktuální sloupce a vyfiltrované/seřazené řádky pro synchronizovaný pohled. */
function evaluateViewRows(sv) {
  const formId = Number(sv.formId) || 1;
  let rows = allRegistrations(formId).filter((r) =>
    matchesViewFilters(r, sv.filters, sv.q)
  );

  const colKeys = Array.isArray(sv.columns) && sv.columns.length
    ? sv.columns.filter((k) => COLUMN_BY_KEY[k])
    : COLUMNS.map((c) => c.key);

  const sort = sv.sort && (sv.sort === 'id' || COLUMN_BY_KEY[sv.sort]) ? sv.sort : 'id';
  const dir = sv.dir === 'desc' ? -1 : 1;
  const colMeta = COLUMN_BY_KEY[sort];
  const coll = new Intl.Collator('cs', { numeric: true, sensitivity: 'base' });

  rows.sort((a, b) => {
    const aSeq = Number(a.seq_id || a.id);
    const bSeq = Number(b.seq_id || b.id);
    if (sort === 'id') return (aSeq - bSeq) * dir;
    const va = String(a[sort] ?? '');
    const vb = String(b[sort] ?? '');

    if (colMeta?.type === 'date' || colMeta?.type === 'datetime') {
      if (!va && !vb) return 0;
      if (!va) return 1;
      if (!vb) return -1;
      return va.localeCompare(vb) * dir;
    }
    if (colMeta?.type === 'zip') {
      const na = parseInt(va.replace(/\s/g, ''), 10) || 0;
      const nb = parseInt(vb.replace(/\s/g, ''), 10) || 0;
      return (na - nb || aSeq - bSeq) * dir;
    }
    const c = coll.compare(va, vb);
    return (c || aSeq - bSeq) * dir;
  });

  const colDefs = [{ key: 'id', label: 'ID' }, ...colKeys.map((k) => COLUMN_BY_KEY[k]).filter(Boolean)];
  return { colKeys, colDefs, rows };
}

/**
 * Automaticky propojí dříve vytvořené listy v hlavním Google Sheetu, které se jmenují
 * stejně jako uložený pohled v DB (např. list „Zeny alergie“ vytvořený před zapnutím synchronizace).
 */
async function autoDiscoverExistingSavedViewTabs(forms) {
  if (!config.sheetId) return;
  try {
    const meta = await api('GET', `${API}/${config.sheetId}?fields=sheets.properties`);
    const sheetTitles = new Map(
      (meta.sheets || []).map((s) => [s.properties.title.toLowerCase(), s.properties])
    );

    const formTabNames = new Set(
      forms.map((f) => ((f.id === 1 ? (f.sheet_tab || config.sheetTab) : f.sheet_tab) || config.sheetTab).toLowerCase())
    );

    const syncedViews = kvGet('synced_view_sheets', []);
    const unlinkedIds = new Set(kvGet('unlinked_view_sheet_ids', []));
    const savedViews = db.prepare('SELECT id, name, config FROM saved_views').all();
    let changed = false;

    for (const v of savedViews) {
      const tabLower = String(v.name || '').trim().toLowerCase();
      if (!tabLower || formTabNames.has(tabLower)) continue;
      const props = sheetTitles.get(tabLower);
      if (!props) continue;

      const syncId = `${config.sheetId}::${tabLower}`;
      if (unlinkedIds.has(syncId)) continue;
      if (syncedViews.some((sv) => sv.id === syncId)) continue;

      let cfg = {};
      try {
        cfg = JSON.parse(v.config || '{}');
      } catch {}

      syncedViews.push({
        id: syncId,
        spreadsheetId: config.sheetId,
        tabName: props.title,
        sheetId: props.sheetId,
        viewId: v.id,
        formId: Number(cfg.formId) || 1,
        columns: Array.isArray(cfg.columns) && cfg.columns.length ? cfg.columns : COLUMNS.map((c) => c.key),
        filters: cfg.filters || {},
        q: cfg.q || '',
        sort: cfg.sortBy || 'id',
        dir: cfg.sortDir || 'asc',
        rowSnapshots: null,
      });
      changed = true;
    }

    if (changed) {
      kvSet('synced_view_sheets', syncedViews);
    }
  } catch (e) {
    console.warn('[sync] autoDiscoverExistingSavedViewTabs warn:', e.message);
  }
}

/**
 * Fáze 1 pro pohledový list (pouze čtení stavu listu): ověří existenci listu a načte jeho aktuální řádky
 * pro porovnání před zápisem. Nikdy nemění DB podle obsahu Google Sheets.
 * Pokud byl list v Google Sheets smazán, vrátí { removed: true }, aby se synchronizace pohledu ukončila.
 */
async function inspectExportedViewSheet(sv) {
  let meta;
  try {
    meta = await api('GET', `${API}/${sv.spreadsheetId}?fields=sheets.properties`);
  } catch (e) {
    console.warn(`[sync] Nelze načíst pohledový Sheet ${sv.spreadsheetId}:`, e.message);
    return { skipped: true };
  }

  const found = (meta.sheets || []).find(
    (s) => s.properties.title.toLowerCase() === String(sv.tabName || '').toLowerCase()
  );
  if (!found) {
    audit({
      actor: ACTOR,
      action: 'view_sync_stopped',
      note: `List pohledu „${sv.tabName}“ byl v Google Sheets smazán – synchronizace tohoto pohledu byla ukončena.`,
    });
    return { removed: true };
  }

  const actualTabName = found.properties.title;
  sv.tabName = actualTabName;
  sv.sheetId = found.properties.sheetId;

  const read = await api(
    'GET',
    `${API}/${sv.spreadsheetId}/values/${enc(q(actualTabName))}?valueRenderOption=FORMATTED_VALUE`
  );
  return { removed: false, actualTabName, currentSheetRows: read.values ?? [] };
}

function normalizeSheetMatrix(rows, width) {
  return (rows || [])
    .filter((r) => Array.isArray(r) && r.some((cell) => String(cell ?? '').trim() !== ''))
    .map((r) => {
      const arr = new Array(width).fill('');
      for (let i = 0; i < width; i++) arr[i] = String(r[i] ?? '').trim();
      return arr;
    });
}

/**
 * Fáze 3 pro pohledový list: zapíše aktuální vyfiltrované a seřazené záznamy z DB do pohledového listu.
 */
async function writeToExportedViewSheet(sv, actualTabName, currentSheetRows, stats) {
  const { colKeys, colDefs, rows } = evaluateViewRows(sv);
  const headerRow = colDefs.map((c) => c.label);
  const dataRows = rows.map((r) =>
    colDefs.map((c) => (c.key === 'id' ? String(r.seq_id || r.id) : String(r[c.key] ?? '')))
  );
  const expectedValues = [headerRow, ...dataRows];

  const curNorm = normalizeSheetMatrix(currentSheetRows, headerRow.length);
  const expNorm = normalizeSheetMatrix(expectedValues, headerRow.length);

  if (JSON.stringify(curNorm) !== JSON.stringify(expNorm)) {
    await api('POST', `${API}/${sv.spreadsheetId}/values/${enc(q(actualTabName))}:clear`, {});
    await api(
      'PUT',
      `${API}/${sv.spreadsheetId}/values/${enc(q(actualTabName) + '!A1')}?valueInputOption=RAW`,
      { values: expectedValues }
    );
    stats.toSheets++;
  }

  const nextSnaps = {};
  for (const r of rows) {
    const seqId = Number(r.seq_id || r.id);
    nextSnaps[seqId] = Object.fromEntries(colKeys.map((k) => [k, String(r[k] ?? '')]));
  }
  sv.rowSnapshots = nextSnaps;
}

/** Odpojí synchronizovaný list pohledu, když uživatel smaže uložený pohled v administraci. */
export function removeSyncedViewByViewId(viewId) {
  const numId = Number(viewId);
  if (!numId) return;
  const list = kvGet('synced_view_sheets', []);
  const unlinked = new Set(kvGet('unlinked_view_sheet_ids', []));
  const kept = [];
  let removed = 0;
  for (const sv of list) {
    if (Number(sv.viewId) === numId) {
      unlinked.add(sv.id);
      removed++;
    } else {
      kept.push(sv);
    }
  }
  kvSet('synced_view_sheets', kept);
  kvSet('unlinked_view_sheet_ids', Array.from(unlinked));
  if (removed > 0) bumpSheetsSyncRevision();
}

/** Jeden jednosměrný synchronizační běh (MCAdmin DB -> Google Sheets pro hlavní listy i pohledy). */
export async function runSync({ force = true } = {}) {
  const cfg = isConfigured();
  if (!cfg.ok) return { skipped: true, reason: cfg.reason };
  if (running) {
    rerun = true;
    rerunForce = rerunForce || force;
    return { skipped: true, reason: 'Synchronizace už běží' };
  }
  const revAtStart = getSheetsSyncRevision();
  const prevStatus = kvGet('sync_status', {});
  const lastSyncedRev = Number(prevStatus.lastSyncedRev) || 0;
  if (!force && revAtStart <= lastSyncedRev) {
    return { skipped: true, reason: 'Žádné změny od poslední synchronizace' };
  }
  running = true;
  const started = Date.now();
  const stats = { mode: 'one-way', fromSheets: 0, toSheets: 0, newFromSheets: 0, appended: 0, restored: 0, deletedRows: 0, conflicts: 0, issues: 0 };
  try {
    const deletedGlobalIds = new Set(db.prepare('SELECT id FROM deleted_registrations').all().map((r) => r.id));

    const forms = allForms();

    // Objevíme případné dříve vyexportované listy uložených pohledů
    await autoDiscoverExistingSavedViewTabs(forms);

    // FÁZE 1: Read-only inspekce vyexportovaných pohledových listů (ověření existence & načtení aktuálních buněk)
    const syncedViews = kvGet('synced_view_sheets', []);
    const activeViewsState = [];
    const unlinkedIds = new Set(kvGet('unlinked_view_sheet_ids', []));

    for (const sv of syncedViews) {
      const readState = await inspectExportedViewSheet(sv);
      if (readState.removed) {
        unlinkedIds.add(sv.id);
        continue;
      }
      activeViewsState.push({ sv, readState });
    }

    // FÁZE 2: Jednosměrný push hlavních listů databází (MCAdmin DB -> Main Form Tabs)
    const syncedTabs = new Set();
    for (const f of forms) {
      const tabName = (f.id === 1 ? (f.sheet_tab || config.sheetTab) : f.sheet_tab) || config.sheetTab;
      if (syncedTabs.has(tabName)) continue;
      syncedTabs.add(tabName);
      await syncFormTab(f, deletedGlobalIds, stats);
    }

    // FÁZE 3: Zápis aktuálního vyfiltrovaného stavu z DB do všech pohledových listů (DB -> View Sheets)
    const finalSyncedViews = [];
    for (const { sv, readState } of activeViewsState) {
      if (!readState.skipped) {
        await writeToExportedViewSheet(sv, readState.actualTabName, readState.currentSheetRows, stats);
      }
      finalSyncedViews.push(sv);
    }
    kvSet('synced_view_sheets', finalSyncedViews);
    kvSet('unlinked_view_sheet_ids', Array.from(unlinkedIds));

    const result = { lastSyncAt: nowLocal(), lastSyncTs: Date.now(), lastResult: 'ok', lastError: null, lastStats: stats, lastDurationMs: Date.now() - started, lastSyncedRev: revAtStart };
    kvSet('sync_status', result);
    consecutiveTransientErrors = 0;
    return result;
  } catch (e) {
    if (e?.isTransient) {
      consecutiveTransientErrors += 1;
    } else {
      consecutiveTransientErrors = 0;
    }
    console.error('[sync] chyba:', e.message);
    insertServiceLog({
      level: (e?.isTransient && consecutiveTransientErrors < 2) ? 'warn' : 'error',
      source: 'sheets',
      statusCode: e?.statusCode || null,
      message: `Chyba synchronizace Google Sheets: ${e.message}`,
      details: e.stack || String(e)
    });
    const prev = kvGet('sync_status', {});
    kvSet('sync_status', { ...prev, lastSyncAt: nowLocal(), lastSyncTs: Date.now(), lastResult: 'error', lastError: e.message });
    throw e;
  } finally {
    running = false;
    if (rerun) {
      const nextForce = rerunForce;
      rerun = false;
      rerunForce = false;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => runSync({ force: nextForce }).catch(() => {}), 500);
    }
  }
}

/** Přepíše všechny listy v Google Sheets přesně podle jednotlivých databází a aktivních pohledů na webu. */
export async function forcePush(actor) {
  const cfg = isConfigured();
  if (!cfg.ok) throw new Error(cfg.reason);
  while (running) await new Promise((r) => setTimeout(r, 200));
  running = true;
  try {
    const HEADERS = getHeaders();
    const colIdx = { ID: 0 };
    COLUMNS.forEach((c, i) => (colIdx[c.key] = i + 1));

    const forms = allForms();
    const pushedTabs = new Set();
    let totalRows = 0;

    for (const f of forms) {
      const tabName = (f.id === 1 ? (f.sheet_tab || config.sheetTab) : f.sheet_tab) || config.sheetTab;
      if (pushedTabs.has(tabName)) continue;
      pushedTabs.add(tabName);

      await ensureTabByName(tabName);
      const recs = allRegistrations(f.id);
      totalRows += recs.length;

      const values = [HEADERS, ...recs.map((r) => rowValues(r, colIdx, HEADERS.length))];
      await api('POST', `${API}/${config.sheetId}/values/${enc(q(tabName))}:clear`, {});
      await api('PUT', `${API}/${config.sheetId}/values/${enc(q(tabName) + '!A1')}?valueInputOption=RAW`, { values });
    }

    // Přepíšeme také všechny aktivní synchronizované pohledové listy
    const syncedViews = kvGet('synced_view_sheets', []);
    for (const sv of syncedViews) {
      try {
        await writeToExportedViewSheet(sv, sv.tabName, [], { toSheets: 0 });
      } catch {}
    }
    kvSet('synced_view_sheets', syncedViews);

    audit({ actor, action: 'force_push', note: `Listy v Google Sheets přepsány podle databáze (${totalRows} řádků v ${pushedTabs.size} listech)` });
    const result = { lastSyncAt: nowLocal(), lastSyncTs: Date.now(), lastResult: 'ok', lastError: null, lastStats: { forcePush: totalRows }, lastSyncedRev: getSheetsSyncRevision() };
    kvSet('sync_status', result);
    return result;
  } finally {
    running = false;
  }
}

export function getExportSheetDefaults() {
  return {
    defaultSheetUrl: config.sheetId ? `https://docs.google.com/spreadsheets/d/${config.sheetId}/edit` : '',
    serviceAccountEmail: serviceAccountEmail(),
    configured: fs.existsSync(config.serviceAccountFile),
  };
}

/**
 * Vyexportuje vybrané sloupce a vyfiltrované řádky pohledu do zadaného Google Sheetu a listu
 * a zaregistruje tento list pro automatickou jednosměrnou synchronizaci (MCAdmin -> Sheets).
 */
export async function exportViewToSheet({ sheetUrl, tabName, columns, rows, viewConfig = {} }) {
  if (!fs.existsSync(config.serviceAccountFile)) {
    throw new Error(`Chybí JSON klíč service accountu (${config.serviceAccountFile}).`);
  }

  const rawUrl = String(sheetUrl || '').trim();
  let spreadsheetId = '';
  if (!rawUrl) {
    spreadsheetId = config.sheetId || '';
  } else {
    const match = rawUrl.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    spreadsheetId = match ? match[1] : rawUrl.replace(/[^a-zA-Z0-9-_]/g, '');
  }
  if (!spreadsheetId) {
    throw new Error('Zadejte platnou adresu (URL) nebo ID Google Sheetu.');
  }

  const cleanTab = String(tabName || '').trim().slice(0, 80);
  if (!cleanTab) {
    throw new Error('Zadejte název listu (záložky), do kterého se má pohled vyexportovat.');
  }

  let meta;
  try {
    meta = await api('GET', `${API}/${spreadsheetId}?fields=sheets.properties`);
  } catch (e) {
    const sa = serviceAccountEmail();
    throw new Error(
      `Nelze otevřít zadaný Google Sheet (${e.message}). Pokud jde o jinou tabulku, nasdílejte ji s právem Editor účtu: ${sa || 'service-account'}`
    );
  }

  const found = meta.sheets?.find(
    (s) => s.properties.title.toLowerCase() === cleanTab.toLowerCase()
  );

  let actualTabName = cleanTab;
  let targetSheetId = 0;

  if (found) {
    actualTabName = found.properties.title;
    targetSheetId = found.properties.sheetId;
    await api('POST', `${API}/${spreadsheetId}/values/${enc(q(actualTabName))}:clear`, {});
  } else {
    const addRes = await api('POST', `${API}/${spreadsheetId}:batchUpdate`, {
      requests: [
        {
          addSheet: {
            properties: {
              title: cleanTab,
              gridProperties: { frozenRowCount: 1 },
            },
          },
        },
      ],
    });
    const props = addRes.replies?.[0]?.addSheet?.properties;
    if (props) {
      actualTabName = props.title;
      targetSheetId = props.sheetId;
    }
  }

  const headerRow = columns.map((c) => c.label);
  const dataRows = rows.map((r) => columns.map((c) => String(r[c.key] ?? '')));
  const values = [headerRow, ...dataRows];

  await api('PUT', `${API}/${spreadsheetId}/values/${enc(q(actualTabName) + '!A1')}?valueInputOption=RAW`, {
    values,
  });

  // Uložíme konfiguraci tohoto pohledového listu pro živou jednosměrnou synchronizaci (MCAdmin -> Sheets)
  const colKeys = columns.map((c) => c.key).filter((k) => k !== 'id');
  const rowSnapshots = {};
  for (const r of rows) {
    const seqId = Number(r.seq_id || r.id);
    rowSnapshots[seqId] = Object.fromEntries(colKeys.map((k) => [k, String(r[k] ?? '')]));
  }

  const syncId = `${spreadsheetId}::${actualTabName.toLowerCase()}`;
  const syncedViews = kvGet('synced_view_sheets', []).filter((sv) => sv.id !== syncId);
  syncedViews.push({
    id: syncId,
    spreadsheetId,
    tabName: actualTabName,
    sheetId: targetSheetId,
    viewId: viewConfig.viewId ? Number(viewConfig.viewId) : null,
    formId: Number(viewConfig.formId) || 1,
    columns: colKeys,
    filters: viewConfig.filters || {},
    q: viewConfig.q || '',
    sort: viewConfig.sort || 'id',
    dir: viewConfig.dir || 'asc',
    rowSnapshots,
  });
  kvSet('synced_view_sheets', syncedViews);

  // Pokud byl tento list dříve odpojen po smazání, odebereme ho ze seznamu odpojených
  const unlinked = new Set(kvGet('unlinked_view_sheet_ids', []));
  if (unlinked.delete(syncId)) {
    kvSet('unlinked_view_sheet_ids', Array.from(unlinked));
  }
  bumpSheetsSyncRevision();

  return {
    ok: true,
    spreadsheetId,
    tabName: actualTabName,
    sheetId: targetSheetId,
    existed: !!found,
    rowsCount: rows.length,
    colsCount: columns.length,
    sheetUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit#gid=${targetSheetId}`,
  };
}


