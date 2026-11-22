// =============================================================================
//  Obousměrná synchronizace DB <-> Google Sheets
//
//  Pravidla (odsouhlasená):
//   1. Klíč řádku = sloupec "ID".
//   2. Změny z webu se pushují hned (debounce 3 s), ze Sheets se čte každých N s.
//   3. Konflikt (stejná buňka změněná na obou stranách) => vyhrává Sheets.
//   4. Nový řádek v Sheets bez ID => nová registrace, ID doplní server.
//   5. Smazání řádku v Sheets (v hlavním listu nebo v listu pohledu) smaže registraci z DB i ze všech ostatních listů.
//   6. Neplatné hodnoty ze Sheets se neimportují => "Problémy se synchronizací",
//      buňka se vrátí na platnou hodnotu z DB.
//   7. Každá změna jde do audit logu.
//
//  Detekce "kdo co změnil" = 3cestné porovnání: hodnota v Sheets vs. v DB vs.
//  snapshot (poslední synchronizovaná hodnota) uložený v tabulce sync_snapshot.
// =============================================================================
import fs from 'node:fs';
import crypto from 'node:crypto';
import { GoogleAuth } from 'google-auth-library';
import { config } from './config.js';
import { db, tx, audit, allRegistrations, allForms, insertRegistration, updateRegistrationField, deleteRegistration, kvGet, kvSet } from './db.js';
import { insertServiceLog } from './db/repos/service-log.repo.js';
import { COLUMNS, COLUMN_BY_KEY, FIELDS } from './fields.js';
import { normalizeValue, validateRegistration, fold, nowLocal } from './validate.js';
import { matchesColumnFilter } from './domain/column-filters.js';

const ACTOR = 'Google Sheets';
const API = 'https://sheets.googleapis.com/v4/spreadsheets';
const getHeaders = () => ['ID', ...COLUMNS.map((c) => c.label)];

let authClient = null;
let running = false;
let rerun = false;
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
  return {
    configured: configured.ok,
    reason: configured.reason,
    sheetUrl: config.sheetId ? `https://docs.google.com/spreadsheets/d/${config.sheetId}/edit` : null,
    tab: config.sheetTab,
    intervalSeconds: config.syncIntervalSeconds,
    serviceAccountEmail: serviceAccountEmail(),
    running,
    ...kvGet('sync_status', {}),
    openIssues: db.prepare('SELECT COUNT(*) AS n FROM sync_issues WHERE resolved = 0').get().n,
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
  if (config.disableSheetsSync) return { ok: false, reason: 'Synchronizace vypnuta (DISABLE_SHEETS_SYNC)' };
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

function addIssue({ kind, sheetRow = null, registrationId = null, field = null, value = null, reason, fingerprint }) {
  const exists = db.prepare('SELECT 1 FROM sync_issues WHERE fingerprint = ? AND resolved = 0').get(fingerprint);
  if (exists) return false;
  db.prepare(
    'INSERT INTO sync_issues (ts, kind, sheet_row, registration_id, field, value, reason, fingerprint) VALUES (?,?,?,?,?,?,?,?)'
  ).run(nowLocal(), kind, sheetRow, registrationId, field, value, reason, fingerprint);
  return true;
}

const rowValues = (rec, colIdx, width) => {
  const arr = new Array(width).fill('');
  arr[colIdx.ID] = String(rec.seq_id || rec.id);
  for (const c of COLUMNS) if (colIdx[c.key] !== undefined) arr[colIdx[c.key]] = rec[c.key] ?? '';
  return arr;
};

/** Naplánuje sync brzy po změně na webu (sloučí víc změn do jednoho běhu). */
export function requestSync(delayMs = 3000) {
  if (!isConfigured().ok) return;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => runSync().catch(() => {}), delayMs);
}

export function startSyncScheduler() {
  const tick = () => runSync().catch(() => {});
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

/** Synchronizuje jeden konkrétní formulář (databázi) s jeho dedikovaným listem v Google Sheets. */
async function syncFormTab(form, snaps, deletedGlobalIds, newSnaps, stats) {
  const tabName = (form.id === 1 ? (form.sheet_tab || config.sheetTab) : form.sheet_tab) || config.sheetTab;
  const sheetId = await ensureTabByName(tabName);
  const read = await api('GET', `${API}/${config.sheetId}/values/${enc(q(tabName))}?valueRenderOption=FORMATTED_VALUE`);
  const rows = read.values ?? [];
  const header = (rows[0] ?? []).map((h) => String(h ?? '').trim());

  const HEADERS = getHeaders();
  const cellWrites = [];
  const missing = HEADERS.filter((h) => !header.includes(h));
  if (missing.length) {
    const start = header.length;
    missing.forEach((h, i) => (header[start + i] = h));
    cellWrites.push({ range: `${q(tabName)}!${colLetter(start)}1`, values: [missing] });
  }
  const colIdx = { ID: header.indexOf('ID') };
  for (const c of COLUMNS) {
    const i = header.indexOf(c.label);
    if (i >= 0) colIdx[c.key] = i;
  }
  const width = header.length;
  const setCell = (rowNum, key, value) =>
    cellWrites.push({ range: `${q(tabName)}!${colLetter(colIdx[key])}${rowNum}`, values: [[value]] });

  // Pouze registrace patřící do tohoto formuláře (klíčované podle pořadového seq_id v rámci formuláře)
  const formRecs = allRegistrations(form.id);
  const recsBySeq = new Map(formRecs.map((r) => [Number(r.seq_id || r.id), r]));
  const deletedSeqSet = new Set(kvGet(`deleted_seq_form_${form.id}`, []).map(Number));

  const seenSeq = new Set();
  const rowsToDelete = [];
  const toAppend = [];

  tx(() => {
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i] ?? [];
      const rowNum = i + 1;
      const cell = (key) => String(row[colIdx[key]] ?? '').trim();
      if (row.every((v) => String(v ?? '').trim() === '')) continue;

      const idRaw = cell('ID');

      // -- pravidlo 4: nový řádek bez ID přidaný přímo v tomto listu Google Sheets --
      if (idRaw === '') {
        const input = Object.fromEntries(FIELDS.map((f) => [f.key, cell(f.key)]));
        const v = validateRegistration(input, form.fieldsConfig);
        if (!v.ok) {
          const reason = Object.entries(v.errors)
            .map(([k, e]) => `${COLUMNS.find((c) => c.key === k)?.label || k}: ${e}`)
            .join(' | ');
          const fp = `new:${form.id}:` + crypto.createHash('sha1').update(JSON.stringify(row)).digest('hex');
          if (addIssue({ kind: `Nový řádek neplatný (${tabName})`, sheetRow: rowNum, reason, fingerprint: fp })) stats.issues++;
          continue;
        }
        const gdpr = normalizeValue({ type: 'bool' }, colIdx.gdpr_consent !== undefined ? cell('gdpr_consent') : '').value;
        const internalId = insertRegistration(v.data, { gdpr, formId: form.id });
        const rec = db.prepare('SELECT * FROM registrations WHERE id = ?').get(internalId);
        const seqId = Number(rec.seq_id || rec.id);
        recsBySeq.set(seqId, rec);
        seenSeq.add(seqId);
        audit({ actor: ACTOR, action: 'create', registrationId: internalId, note: `Nový řádek ${rowNum} přidaný v Google Sheets (${tabName} #${seqId})` });
        setCell(rowNum, 'ID', String(seqId));
        for (const c of COLUMNS) if (colIdx[c.key] !== undefined && cell(c.key) !== String(rec[c.key] ?? '')) setCell(rowNum, c.key, rec[c.key]);
        newSnaps.set(rec.id, Object.fromEntries(COLUMNS.map((c) => [c.key, rec[c.key]])));
        stats.newFromSheets++;
        continue;
      }

      const seqId = /^\d+$/.test(idRaw) ? Number(idRaw) : NaN;
      if (Number.isNaN(seqId)) {
        if (addIssue({ kind: `Neplatné ID (${tabName})`, sheetRow: rowNum, value: idRaw, reason: 'ID musí být číslo (nebo prázdné pro nový řádek).', fingerprint: `badid:${form.id}:${rowNum}:${idRaw}` })) stats.issues++;
        continue;
      }

      // Pokud byl záznam v tomto formuláři smazán (nebo v hlavním listu zůstal záznam patřící jinému formuláři), smažeme řádek z listu
      if (deletedSeqSet.has(seqId) || (form.id === 1 && deletedGlobalIds.has(seqId))) {
        rowsToDelete.push(i);
        continue;
      }

      const rec = recsBySeq.get(seqId);
      if (!rec) {
        // Kontrola, zda v hlavním listu nezůstal omylem zapsaný záznam z vedlejšího formuláře (podle globálního ID)
        const otherFormRec = db.prepare('SELECT id, form_id FROM registrations WHERE id = ? AND form_id != ?').get(seqId, form.id);
        if (otherFormRec) {
          rowsToDelete.push(i);
          continue;
        }
        if (addIssue({ kind: `Neznámé ID (${tabName})`, sheetRow: rowNum, registrationId: seqId, reason: `Registrace s ID ${seqId} v databázi „${form.title}“ neexistuje.`, fingerprint: `unk:${form.id}:${rowNum}:${seqId}` })) stats.issues++;
        continue;
      }

      if (seenSeq.has(seqId)) {
        if (addIssue({ kind: `Duplicitní ID (${tabName})`, sheetRow: rowNum, registrationId: rec.id, reason: `ID ${seqId} je v listu „${tabName}“ vícekrát – tento řádek se ignoruje.`, fingerprint: `dup:${form.id}:${rowNum}:${seqId}` })) stats.issues++;
        continue;
      }

      seenSeq.add(seqId);
      const snap = snaps.get(rec.id) ?? null;
      const final = {};

      for (const c of COLUMNS) {
        if (colIdx[c.key] === undefined) {
          final[c.key] = rec[c.key];
          continue;
        }
        const sheetVal = cell(c.key);
        const dbVal = String(rec[c.key] ?? '');
        const snapVal = snap ? String(snap[c.key] ?? '') : null;

        if (c.readonly) {
          if (sheetVal !== dbVal) setCell(rowNum, c.key, dbVal);
          final[c.key] = dbVal;
          continue;
        }

        const sheetChanged = snap !== null && sheetVal !== snapVal;
        const dbChanged = snap === null ? sheetVal !== dbVal : dbVal !== snapVal;

        if (sheetChanged) {
          const n = normalizeValue(c, sheetVal);
          if (n.ok) {
            if (n.value !== dbVal) {
              const conflict = dbChanged;
              updateRegistrationField(rec.id, c.key, n.value);
              rec[c.key] = n.value;
              audit({
                actor: ACTOR,
                action: conflict ? 'conflict' : 'update',
                registrationId: rec.id,
                field: c.key,
                oldValue: dbVal,
                newValue: n.value,
                note: conflict ? `Konflikt (${tabName}): na webu změněno na „${dbVal}“, vyhrála hodnota ze Sheets` : null,
              });
              stats.fromSheets++;
              if (conflict) stats.conflicts++;
            }
            if (n.value !== sheetVal) setCell(rowNum, c.key, n.value);
            final[c.key] = n.value;
          } else {
            if (addIssue({ kind: `Neplatná hodnota (${tabName})`, sheetRow: rowNum, registrationId: rec.id, field: c.label, value: sheetVal, reason: `${n.error} Buňka vrácena na „${dbVal}“.`, fingerprint: `inv:${form.id}:${rec.id}:${c.key}:${sheetVal}` })) stats.issues++;
            setCell(rowNum, c.key, dbVal);
            final[c.key] = dbVal;
          }
        } else {
          if (dbChanged) {
            setCell(rowNum, c.key, dbVal);
            stats.toSheets++;
          }
          final[c.key] = dbVal;
        }
      }
      newSnaps.set(rec.id, final);
    }

    // -- záznamy v DB pro tento formulář, které v listu chybí: nové z webu, nebo smazané v Sheets --
    for (const rec of recsBySeq.values()) {
      const seqId = Number(rec.seq_id || rec.id);
      if (seenSeq.has(seqId)) continue;
      if (snaps.has(rec.id)) {
        // Záznam v Google Sheets dříve existoval, ale uživatel ho v Sheets smazal => smažeme z DB
        deleteRegistration(rec.id);
        deletedGlobalIds.add(rec.id);
        const delList = kvGet(`deleted_seq_form_${form.id}`, []);
        if (!delList.includes(seqId)) {
          delList.push(seqId);
          kvSet(`deleted_seq_form_${form.id}`, delList);
        }
        audit({
          actor: ACTOR,
          action: 'delete',
          registrationId: rec.id,
          oldValue: JSON.stringify(rec),
          note: `Řádek smazán v Google Sheets (${tabName} #${seqId}: ${rec.first_name} ${rec.last_name})`,
        });
        stats.deletedRows++;
      } else {
        // Záznam vznikl na webu a v Sheets ještě není => přidáme ho do Sheets
        toAppend.push(rowValues(rec, colIdx, width));
        stats.appended++;
        newSnaps.set(rec.id, Object.fromEntries(COLUMNS.map((c) => [c.key, rec[c.key]])));
      }
    }
  });

  // ---- zápisy do Sheets pro tento list: buňky -> mazání řádků -> přidání řádků ----
  for (let i = 0; i < cellWrites.length; i += 500) {
    await api('POST', `${API}/${config.sheetId}/values:batchUpdate`, { valueInputOption: 'RAW', data: cellWrites.slice(i, i + 500) });
  }
  if (rowsToDelete.length) {
    const requests = rowsToDelete
      .sort((a, b) => b - a)
      .map((idx) => ({ deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: idx, endIndex: idx + 1 } } }));
    await api('POST', `${API}/${config.sheetId}:batchUpdate`, { requests });
    stats.deletedRows += rowsToDelete.length;
  }
  if (toAppend.length) {
    await api(
      'POST',
      `${API}/${config.sheetId}/values/${enc(q(tabName) + '!A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      { values: toAppend }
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
 * stejně jako uložený pohled v DB (např. list „Zeny alergie“ vytvořený před zapnutím 2-way syncu).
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
 * Fáze 1 pro pohledový list: přečte změny buněk a nově přidané řádky z pohledového listu v Google Sheets do DB.
 * Pokud byl list v Google Sheets smazán, vrátí { removed: true }, aby se synchronizace pohledu ukončila.
 */
async function readFromExportedViewSheet(sv, snaps, deletedGlobalIds, stats) {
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
  const sheetRows = read.values ?? [];
  const header = (sheetRows[0] ?? []).map((h) => String(h ?? '').trim());

  const colIdx = { ID: header.indexOf('ID') };
  for (const c of COLUMNS) {
    const idx = header.indexOf(c.label);
    if (idx >= 0) colIdx[c.key] = idx;
  }

  const formId = Number(sv.formId) || 1;
  const formRecs = allRegistrations(formId);
  const recsBySeq = new Map(formRecs.map((r) => [Number(r.seq_id || r.id), r]));
  const deletedSeqSet = new Set(kvGet(`deleted_seq_form_${formId}`, []).map(Number));

  // Pokud ještě nemáme snapshot tohoto pohledu (např. čerstvě objevený list), inicializujeme ho podle aktuální DB
  const isInitialDiscovery = !sv.rowSnapshots;
  if (isInitialDiscovery) {
    sv.rowSnapshots = {};
    for (const r of formRecs) {
      const sId = Number(r.seq_id || r.id);
      sv.rowSnapshots[sId] = Object.fromEntries(COLUMNS.map((c) => [c.key, String(r[c.key] ?? '')]));
    }
  }

  const seenViewSeq = new Set();

  tx(() => {
    for (let i = 1; i < sheetRows.length; i++) {
      const row = sheetRows[i] ?? [];
      const rowNum = i + 1;
      if (row.every((v) => String(v ?? '').trim() === '')) continue;

      const cell = (key) => (colIdx[key] !== undefined && colIdx[key] >= 0 ? String(row[colIdx[key]] ?? '').trim() : '');
      const idRaw = cell('ID');

      // Nový řádek bez ID přidaný přímo v pohledovém listu
      if (idRaw === '') {
        const data = {};
        // Předvyplníme sloupce podle aktivního filtru pohledu (např. Pohlaví = Žena)
        for (const [fk, fobj] of Object.entries(sv.filters || {})) {
          if (Array.isArray(fobj?.values) && fobj.values.length > 0) {
            data[fk] = String(fobj.values[0]);
          } else if (Array.isArray(fobj) && fobj.length > 0) {
            data[fk] = String(fobj[0]);
          }
        }

        let hasInvalid = false;
        let hasAnyUserValue = false;

        for (const f of FIELDS) {
          if (colIdx[f.key] !== undefined && colIdx[f.key] >= 0) {
            const rawVal = cell(f.key);
            if (rawVal !== '') {
              hasAnyUserValue = true;
              const n = normalizeValue({ ...f, required: false }, rawVal);
              if (!n.ok) {
                const fp = `vnew:${sv.id}:${rowNum}:${f.key}:${rawVal}`;
                if (
                  addIssue({
                    kind: `Nový řádek v pohledu neplatný (${actualTabName})`,
                    sheetRow: rowNum,
                    field: f.label,
                    value: rawVal,
                    reason: n.error,
                    fingerprint: fp,
                  })
                ) {
                  stats.issues++;
                }
                hasInvalid = true;
              } else {
                data[f.key] = n.value;
              }
            }
          }
          if (data[f.key] === undefined) {
            data[f.key] = f.type === 'bool' ? 'Ne' : '';
          }
        }

        if (hasInvalid || !hasAnyUserValue) continue;

        const gdpr =
          colIdx.gdpr_consent !== undefined && colIdx.gdpr_consent >= 0 && cell('gdpr_consent')
            ? normalizeValue({ type: 'bool' }, cell('gdpr_consent')).value
            : 'Ano';
        const internalId = insertRegistration(data, { gdpr, formId });
        const newRec = db.prepare('SELECT * FROM registrations WHERE id = ?').get(internalId);
        const seqId = Number(newRec.seq_id || newRec.id);
        recsBySeq.set(seqId, newRec);
        seenViewSeq.add(seqId);
        audit({
          actor: ACTOR,
          action: 'create',
          registrationId: internalId,
          note: `Nový řádek ${rowNum} přidaný v listu pohledu „${actualTabName}“ (#${seqId})`,
        });
        stats.newFromSheets++;
        continue;
      }

      const seqId = /^\d+$/.test(idRaw) ? Number(idRaw) : NaN;
      if (Number.isNaN(seqId)) continue;
      if (deletedSeqSet.has(seqId) || (formId === 1 && deletedGlobalIds.has(seqId))) continue;

      seenViewSeq.add(seqId);

      const rec = recsBySeq.get(seqId);
      if (!rec) continue;

      const viewSnap = sv.rowSnapshots?.[seqId] || null;
      const mainSnap = snaps.get(rec.id) || null;

      for (const c of COLUMNS) {
        if (colIdx[c.key] === undefined || colIdx[c.key] < 0 || c.readonly) continue;
        const sheetVal = cell(c.key);
        const dbVal = String(rec[c.key] ?? '');
        const snapVal =
          viewSnap && viewSnap[c.key] !== undefined
            ? String(viewSnap[c.key] ?? '')
            : mainSnap && mainSnap[c.key] !== undefined
            ? String(mainSnap[c.key] ?? '')
            : dbVal;

        if (sheetVal !== snapVal) {
          const n = normalizeValue({ ...c, required: false }, sheetVal);
          if (n.ok) {
            if (n.value !== dbVal) {
              updateRegistrationField(rec.id, c.key, n.value);
              rec[c.key] = n.value;
              audit({
                actor: ACTOR,
                action: 'update',
                registrationId: rec.id,
                field: c.key,
                oldValue: dbVal,
                newValue: n.value,
                note: `Upraveno v listu pohledu „${actualTabName}“`,
              });
              stats.fromSheets++;
            }
          } else {
            const fp = `vinv:${sv.id}:${rec.id}:${c.key}:${sheetVal}`;
            if (
              addIssue({
                kind: `Neplatná hodnota (${actualTabName})`,
                sheetRow: rowNum,
                registrationId: rec.id,
                field: c.label,
                value: sheetVal,
                reason: `${n.error} Buňka vrácena na „${dbVal}“.`,
                fingerprint: fp,
              })
            ) {
              stats.issues++;
            }
          }
        }
      }
    }

    // Kontrola smazaných řádků v listu pohledu:
    // Pokud byl záznam dříve v tomto pohledu (existuje v sv.rowSnapshots), ale uživatel ho v listu pohledu smazal
    if (!isInitialDiscovery && sv.rowSnapshots) {
      for (const snapSeqStr of Object.keys(sv.rowSnapshots)) {
        const snapSeq = Number(snapSeqStr);
        if (seenViewSeq.has(snapSeq)) continue;
        if (deletedSeqSet.has(snapSeq)) continue;
        const rec = recsBySeq.get(snapSeq);
        if (!rec) continue;
        if (deletedGlobalIds.has(rec.id)) continue;

        // Pokud záznam v DB stále odpovídá filtrům pohledu (tzn. neměl zmizet kvůli změně na webu),
        // znamená to, že ho uživatel smazal v listu v Google Sheets => smažeme ho i z DB
        if (matchesViewFilters(rec, sv.filters, sv.q)) {
          deleteRegistration(rec.id);
          deletedGlobalIds.add(rec.id);
          deletedSeqSet.add(snapSeq);
          audit({
            actor: ACTOR,
            action: 'delete',
            registrationId: rec.id,
            oldValue: JSON.stringify(rec),
            note: `Řádek smazán v listu pohledu „${actualTabName}“ (#${snapSeq}: ${rec.first_name} ${rec.last_name})`,
          });
          stats.deletedRows++;
        }
      }
    }
  });

  return { removed: false, actualTabName, currentSheetRows: sheetRows };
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
  for (const sv of list) {
    if (Number(sv.viewId) === numId) {
      unlinked.add(sv.id);
    } else {
      kept.push(sv);
    }
  }
  kvSet('synced_view_sheets', kept);
  kvSet('unlinked_view_sheet_ids', Array.from(unlinked));
}

/** Jeden synchronizační běh (3cestný merge pro každou databázi/formulář i pro vyexportované listy pohledů). */
export async function runSync() {
  const cfg = isConfigured();
  if (!cfg.ok) return { skipped: true, reason: cfg.reason };
  if (running) {
    rerun = true;
    return { skipped: true, reason: 'Synchronizace už běží' };
  }
  running = true;
  const started = Date.now();
  const stats = { fromSheets: 0, toSheets: 0, newFromSheets: 0, appended: 0, restored: 0, deletedRows: 0, conflicts: 0, issues: 0 };
  try {
    const snaps = new Map(db.prepare('SELECT * FROM sync_snapshot').all().map((s) => [s.registration_id, JSON.parse(s.data)]));
    const deletedGlobalIds = new Set(db.prepare('SELECT id FROM deleted_registrations').all().map((r) => r.id));
    const newSnaps = new Map();

    const forms = allForms();

    // Objevíme případné dříve vyexportované listy uložených pohledů
    await autoDiscoverExistingSavedViewTabs(forms);

    // FÁZE 1: Čtení změn z vyexportovaných pohledových listů (View Sheets -> DB)
    const syncedViews = kvGet('synced_view_sheets', []);
    const activeViewsState = [];
    const unlinkedIds = new Set(kvGet('unlinked_view_sheet_ids', []));

    for (const sv of syncedViews) {
      const readState = await readFromExportedViewSheet(sv, snaps, deletedGlobalIds, stats);
      if (readState.removed) {
        unlinkedIds.add(sv.id);
        continue;
      }
      activeViewsState.push({ sv, readState });
    }

    // FÁZE 2: Obousměrná synchronizace hlavních listů databází (Main Form Tabs <-> DB)
    const syncedTabs = new Set();
    for (const f of forms) {
      const tabName = (f.id === 1 ? (f.sheet_tab || config.sheetTab) : f.sheet_tab) || config.sheetTab;
      if (syncedTabs.has(tabName)) continue;
      syncedTabs.add(tabName);
      await syncFormTab(f, snaps, deletedGlobalIds, newSnaps, stats);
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

    // Snapshot hlavních záznamů ukládáme až PO úspěšném zápisu
    tx(() => {
      const up = db.prepare('INSERT INTO sync_snapshot (registration_id, data) VALUES (?, ?) ON CONFLICT(registration_id) DO UPDATE SET data = excluded.data');
      for (const [id, data] of newSnaps) up.run(id, JSON.stringify(data));
    });

    const result = { lastSyncAt: nowLocal(), lastSyncTs: Date.now(), lastResult: 'ok', lastError: null, lastStats: stats, lastDurationMs: Date.now() - started };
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
      rerun = false;
      requestSync(500);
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
    const allPushedRecs = [];

    for (const f of forms) {
      const tabName = (f.id === 1 ? (f.sheet_tab || config.sheetTab) : f.sheet_tab) || config.sheetTab;
      if (pushedTabs.has(tabName)) continue;
      pushedTabs.add(tabName);

      await ensureTabByName(tabName);
      const recs = allRegistrations(f.id);
      totalRows += recs.length;
      allPushedRecs.push(...recs);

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

    tx(() => {
      db.exec('DELETE FROM sync_snapshot');
      const ins = db.prepare('INSERT INTO sync_snapshot (registration_id, data) VALUES (?, ?)');
      for (const r of allPushedRecs) ins.run(r.id, JSON.stringify(Object.fromEntries(COLUMNS.map((c) => [c.key, r[c.key]]))));
    });
    audit({ actor, action: 'force_push', note: `Listy v Google Sheets přepsány podle databáze (${totalRows} řádků v ${pushedTabs.size} listech)` });
    const result = { lastSyncAt: nowLocal(), lastSyncTs: Date.now(), lastResult: 'ok', lastError: null, lastStats: { forcePush: totalRows } };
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
 * a zaregistruje tento list pro automatickou obousměrnou synchronizaci.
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

  // Uložíme konfiguraci tohoto pohledového listu pro živou obousměrnou synchronizaci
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


