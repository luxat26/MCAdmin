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
import { config } from './config.js';
import { audit, allRegistrations, allForms, kvGet, kvSet, getSheetsSyncRevision, bumpSheetsSyncRevision } from './db.js';
import { insertServiceLog } from './db/repos/service-log.repo.js';
import { COLUMNS, columnsForForm } from './fields.js';
import { nowLocal } from './validate.js';
import {
  API, q, colLetter, enc, checkSheetsConfig, serviceAccountEmail,
  isTransientSheetsError, executeWithSheetsRetry, requestSheetsApi, ensureTabByName, ensureGridColumns, getExportSheetDefaults,
  replaceTabValues, enqueueSheetsJob,
} from './services/sheets-client.js';
import { withShownPaymentStatus } from './domain/payment-status.js';
import { resolveFormSheetTarget, buildWorkshopSheet, withUniqueLabels, normalizeCell } from './domain/sheet-targets.js';
import { findCatalog, listColumns, listRows } from './db/repos/catalogs.repo.js';
import { listLecturerEmailsByRowIds } from './db/repos/lecturer-portal.repo.js';
import {
  autoDiscoverExistingSavedViewTabs, inspectExportedViewSheet,
  writeToExportedViewSheet, removeSyncedViewByViewId, updateSyncedViewConfig, exportViewToSheet,
  hasOutdatedViewRows, listPausedViews,
} from './services/sheets-views.js';

/** Odstup opakování po chybě: 30 s, pak dvojnásobek až do 30 minut (kvóta Google API). */
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 30 * 60_000;

let running = false;
let pendingSync = null;
let debounceTimer = null;
let syncStartupTimer = null;
let syncIntervalTimer = null;
let consecutiveTransientErrors = 0;

/**
 * Returns the current Google Sheets synchronization status and configuration summary.
 * @returns {Record<string, any>}
 */
export function sheetsStatus() {
  const configured = checkSheetsConfig();
  const syncStatus = kvGet('sync_status', {});
  const editions = formSheetTargets().map(({ form, target }) => ({
    formId: form.id,
    title: form.title,
    url: `https://docs.google.com/spreadsheets/d/${target.spreadsheetId}/edit`,
    tabs: [target.participantsTab, target.workshopsTab],
  }));
  return {
    configured: configured.ok,
    reason: configured.reason,
    sheetUrl: config.sheetId ? `https://docs.google.com/spreadsheets/d/${config.sheetId}/edit` : null,
    editions,
    tab: config.sheetTab,
    intervalSeconds: config.syncIntervalSeconds,
    serviceAccountEmail: serviceAccountEmail(),
    running,
    ...syncStatus,
    pausedViews: listPausedViews(),
    dirty: getSheetsSyncRevision() > (Number(syncStatus.lastSyncedRev) || 0),
  };
}

/** Přepíše celý list hlavičkou a záznamy (klíč řádku = sloupec ID). */
async function overwriteTab(spreadsheetId, tabName, columns, records) {
  const grid = await ensureTabByName(spreadsheetId, tabName);
  const headers = ['ID', ...withUniqueLabels(columns).map((c) => c.label)];
  const values = [headers, ...records.map((r) => [String(r.seq_id || r.id), ...columns.map((c) => r[c.key] ?? '')])];
  await replaceTabValues({ spreadsheetId, tabName, grid, values });
}

/**
 * Naplánuje sync brzy po změně na webu (sloučí víc změn do jednoho běhu).
 * @param {number} [delayMs=3000]
 * @returns {void}
 */
export function requestSync(delayMs = 3000) {
  bumpSheetsSyncRevision();
  if (!checkSheetsConfig().ok) return;
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => runSync({ force: false }).catch(() => {}), delayMs);
}

/**
 * Starts the startup and periodic background synchronization timers.
 * @returns {void}
 */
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
 * @param {{ header?: string[], rows?: any[][], formRecs?: Array<Record<string, any>>, columns?: Array<{ key: string, label: string }>, tabName?: string }} [options={}]
 * @returns {{ header: string[], cellWrites: Array<{ range: string, values: any[][] }>, rowsToDelete: number[], toAppend: any[][], statsDelta: { toSheets: number, appended: number, deletedRows: number } }}
 */
export function planOneWayTabSync({
  header = [],
  rows = [],
  formRecs = [],
  columns: sheetColumns = COLUMNS,
  tabName = config.sheetTab,
} = {}) {
  const columns = withUniqueLabels(sheetColumns);
  const nextHeader = (header || []).map((h) => String(h ?? '').trim());
  const expectedHeaders = ['ID', ...columns.map((c) => c.label)];
  const cellWrites = [];
  const missing = expectedHeaders.filter((h) => !nextHeader.includes(h));
  if (missing.length) {
    // Ruční poznámky vpravo nemusí mít hlavičku; nové sloupce přijdou až za ně (#370).
    const start = rows.reduce((max, r) => Math.max(max, r?.length ?? 0), nextHeader.length);
    while (nextHeader.length < start) nextHeader.push('');
    nextHeader.push(...missing);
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

    const cell = (key) => (colIdx[key] !== undefined && colIdx[key] >= 0 ? normalizeCell(row[colIdx[key]]) : '');
    const idRaw = cell('ID');
    const seqId = /^\d+$/.test(idRaw) ? Number(idRaw) : NaN;

    if (
      idRaw === '' ||
      Number.isNaN(seqId) ||
      // #266: řádek mizí jen bez živého záznamu – tombstony ani interní id (jiného ročníku) nerozhodují.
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
      if (cell(c.key) !== normalizeCell(dbVal)) {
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

/** Ročníky, které se syncují, s jejich cílovou tabulkou a listy (#230). */
function formSheetTargets() {
  return allForms()
    .map((form) => ({ form, target: resolveFormSheetTarget(form, config.sheetId) }))
    .filter((x) => x.target);
}

/** Číselníky ročníku pro list Workshopy, včetně tabulek, na které odkazují sloupce workshopů. */
export function loadWorkshopSheet(form) {
  const workshops = findCatalog('workshops', { formId: form.id });
  if (!workshops) return { columns: [], records: [] };
  const withColumns = (cat) => ({
    ...cat,
    columns: listColumns(cat.id).map((c) => ({ ...c, linkSlug: c.linkCatalogId ? findCatalog(c.linkCatalogId)?.slug : undefined })),
    rows: listRows(cat.id),
  });
  const catalogs = { workshops: withColumns(workshops) };
  const slugs = new Set(['lecturers', 'blocks', 'rooms', 'workshop_terms']);
  for (const c of catalogs.workshops.columns) if (c.linkSlug) slugs.add(c.linkSlug);
  for (const slug of slugs) {
    const cat = findCatalog(slug, { formId: form.id });
    if (cat) catalogs[slug] = withColumns(cat);
  }
  const lecturerEmails = listLecturerEmailsByRowIds((catalogs.lecturers?.rows || []).map((r) => r.id));
  return buildWorkshopSheet(catalogs, { lecturerEmails, eventStart: form.event_start || '' });
}

/** Jednosměrně promítne záznamy do jednoho listu (klíč řádku = sloupec ID). */
async function syncTab({ spreadsheetId, tabName, columns, records }, stats) {
  const grid = await ensureTabByName(spreadsheetId, tabName);
  const read = await requestSheetsApi({
    method: 'GET',
    url: `${API}/${spreadsheetId}/values/${enc(q(tabName))}?valueRenderOption=FORMATTED_VALUE`,
  });
  const rows = read.values ?? [];
  // Cizí (ručně vytvořený) list stejného jména nesmažeme: MCAdmin vlastní jen list s „ID“ v A1 (#230).
  if (rows.some((r) => (r ?? []).some((v) => String(v ?? '').trim() !== '')) && String(rows[0]?.[0] ?? '').trim() !== 'ID') {
    insertServiceLog({
      level: 'warn',
      source: 'sheets',
      message: `List „${tabName}“ přeskočen: nepatří MCAdminu (buňka A1 není „ID“). Přejmenujte ho nebo vyprázdněte.`,
      details: `spreadsheet ${spreadsheetId}`,
    });
    return;
  }

  const plan = planOneWayTabSync({
    header: rows[0] ?? [],
    rows,
    formRecs: records,
    columns,
    tabName,
  });

  stats.toSheets += plan.statsDelta.toSheets;
  stats.appended += plan.statsDelta.appended;

  // Nové sloupce (pole formuláře, sloupec číselníku) se musí vejít do mřížky listu.
  await ensureGridColumns(spreadsheetId, grid, plan.header.length);

  // ---- zápisy do Sheets pro tento list: buňky -> mazání řádků -> přidání řádků ----
  for (let i = 0; i < plan.cellWrites.length; i += 500) {
    await requestSheetsApi({
      method: 'POST',
      url: `${API}/${spreadsheetId}/values:batchUpdate`,
      data: {
        valueInputOption: 'RAW',
        data: plan.cellWrites.slice(i, i + 500),
      },
    });
  }
  if (plan.rowsToDelete.length) {
    const requests = [...plan.rowsToDelete]
      .sort((a, b) => b - a)
      .map((idx) => ({ deleteDimension: { range: { sheetId: grid.sheetId, dimension: 'ROWS', startIndex: idx, endIndex: idx + 1 } } }));
    await requestSheetsApi({
      method: 'POST',
      url: `${API}/${spreadsheetId}:batchUpdate`,
      data: { requests },
    });
    stats.deletedRows += plan.rowsToDelete.length;
  }
  if (plan.toAppend.length) {
    await requestSheetsApi({
      method: 'POST',
      url: `${API}/${spreadsheetId}/values/${enc(q(tabName) + '!A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      data: { values: plan.toAppend },
    });
  }
}

/** Promítne ročník do jeho tabulky: list účastníků a list Workshopy (#230). */
async function syncFormTabs(form, target, stats) {
  await syncTab({
    spreadsheetId: target.spreadsheetId,
    tabName: target.participantsTab,
    columns: columnsForForm(COLUMNS, form.fieldsConfig),
    records: allRegistrations(form.id).map(withShownPaymentStatus),
  }, stats);
  const workshopSheet = loadWorkshopSheet(form);
  await syncTab({
    spreadsheetId: target.spreadsheetId,
    tabName: target.workshopsTab,
    columns: workshopSheet.columns,
    records: workshopSheet.records,
  }, stats);
}

/**
 * Zapíše pohled do jeho listu. Propojení se během běhu mohlo změnit nebo zrušit, proto se čte znovu
 * těsně před zápisem. Chyba jednoho pohledu nezastaví ostatní listy, běh ji ohlásí na konci (#370).
 */
async function writeView(linked, state, stats, failedViews) {
  const sv = kvGet('synced_view_sheets', []).find((x) => x.id === linked.id && x.sheetId === linked.sheetId);
  if (!sv) return;
  try {
    await writeToExportedViewSheet({ sv, actualTabName: sv.tabName, ...state, stats });
  } catch (error) {
    failedViews.push({ sv, error });
  }
}

/** Do konce běhu nejsou listy v souladu s DB: po pádu nebo restartu se běh zopakuje i beze změny dat. */
function markUnfinished(rev) {
  const prev = kvGet('sync_status', {});
  kvSet('sync_status', { ...prev, lastSyncedRev: Math.min(Number(prev.lastSyncedRev) || 0, rev - 1) });
}

function nextRetry(rev) {
  const prev = kvGet('sync_status', {}).retry;
  const attempts = prev?.rev === rev ? prev.attempts + 1 : 1;
  return { rev, attempts, at: Date.now() + Math.min(RETRY_BASE_MS * 2 ** (attempts - 1), RETRY_MAX_MS) };
}

/** Uloží výsledek doběhlého běhu. `rev` je revize přečtená před čtením DB – pozdější změny pošle další běh. */
function finishRun({ rev, stats, started, failedViews }) {
  const prev = kvGet('sync_status', {});
  const lastError = failedViews.length
    ? `Nepodařilo se zapsat pohledy: ${failedViews.map(({ sv, error }) => `„${sv.tabName}“ (${error.message})`).join(', ')}`
    : null;
  if (lastError && lastError !== prev.lastError) insertServiceLog({ level: 'warn', source: 'sheets', message: lastError });
  // Smazaná nebo nesdílená tabulka (404/403) se sama nespraví: zkusí se až při další změně dat nebo ručně.
  const retry = failedViews.some(({ error }) => ![403, 404].includes(error.statusCode));
  const result = {
    lastSyncAt: nowLocal(), lastSyncTs: Date.now(), lastResult: lastError ? 'error' : 'ok', lastError, lastStats: stats,
    lastDurationMs: Date.now() - started, lastSyncedRev: retry ? prev.lastSyncedRev : rev, ...(retry && { retry: nextRetry(rev) }),
  };
  kvSet('sync_status', result);
  consecutiveTransientErrors = 0;
  return result;
}

function failRun(e, rev) {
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
    details: e.stack || String(e),
  });
  const prev = kvGet('sync_status', {});
  kvSet('sync_status', { ...prev, lastSyncAt: nowLocal(), lastSyncTs: Date.now(), lastResult: 'error', lastError: e.message, retry: nextRetry(rev) });
}

/**
 * Runs one one-way synchronization pass (MCAdmin DB -> Google Sheets for main tabs and saved views).
 * Requests made while another job runs share a single following pass and its result (#370).
 * @param {{ force?: boolean }} [options={}]
 * @returns {Promise<Record<string, any>>}
 */
export async function runSync({ force = true } = {}) {
  const cfg = checkSheetsConfig();
  if (!cfg.ok) return { skipped: true, reason: cfg.reason };
  if (pendingSync) {
    pendingSync.force ||= force;
    return pendingSync.result;
  }
  const request = { force };
  pendingSync = request;
  request.result = enqueueSheetsJob(() => {
    pendingSync = null;
    return syncPass(request.force);
  });
  return request.result;
}

async function syncPass(force) {
  const revAtStart = getSheetsSyncRevision();
  const prevStatus = kvGet('sync_status', {});
  const lastSyncedRev = Number(prevStatus.lastSyncedRev) || 0;
  // Po chybě bez opakování (403/404) se čeká na změnu dat nebo ruční běh, ne na každou minutu.
  if (!force && revAtStart <= lastSyncedRev && (prevStatus.lastResult === 'error' || !hasOutdatedViewRows())) {
    return { skipped: true, reason: 'Žádné změny od poslední synchronizace' };
  }
  if (!force && prevStatus.retry?.rev === revAtStart && Date.now() < prevStatus.retry.at) {
    return { skipped: true, reason: 'Po chybě se čeká na další pokus' };
  }
  markUnfinished(revAtStart);
  running = true;
  const started = Date.now();
  const stats = { mode: 'one-way', toSheets: 0, appended: 0, deletedRows: 0, issues: 0 };
  try {
    const forms = allForms();
    const targets = formSheetTargets();

    // Objevíme případné dříve vyexportované listy uložených pohledů
    await autoDiscoverExistingSavedViewTabs(forms);

    // FÁZE 1: Read-only inspekce vyexportovaných pohledových listů (ověření existence & načtení aktuálních buněk)
    const activeViewsState = [];
    const failedViews = [];
    for (const sv of kvGet('synced_view_sheets', [])) {
      try {
        const readState = await inspectExportedViewSheet(sv);
        if (!readState.removed) activeViewsState.push({ sv, readState });
      } catch (error) {
        failedViews.push({ sv, error });
      }
    }

    // FÁZE 2: Jednosměrný push ročníků s vlastní tabulkou (MCAdmin DB -> Účastníci + Workshopy, #230)
    for (const { form, target } of targets) {
      await syncFormTabs(form, target, stats);
    }

    // FÁZE 3: Zápis aktuálního vyfiltrovaného stavu z DB do všech pohledových listů (DB -> View Sheets)
    for (const { sv, readState } of activeViewsState) await writeView(sv, readState, stats, failedViews);
    return finishRun({ rev: revAtStart, stats, started, failedViews });
  } catch (e) {
    failRun(e, revAtStart);
    throw e;
  } finally {
    running = false;
  }
}

/**
 * Overwrites all tabs in Google Sheets to match the MCAdmin database and active synced views.
 * @param {string} actor
 * @returns {Promise<Record<string, any>>}
 */
export async function forcePush(actor) {
  const cfg = checkSheetsConfig();
  if (!cfg.ok) throw new Error(cfg.reason);
  return enqueueSheetsJob(() => overwriteAll(actor));
}

async function overwriteAll(actor) {
  const revAtStart = getSheetsSyncRevision();
  const started = Date.now();
  markUnfinished(revAtStart);
  running = true;
  try {
    let totalRows = 0;
    let tabCount = 0;
    for (const { form, target } of formSheetTargets()) {
      // List ročníku obsahuje jen sloupce, které ročník používá (#196).
      const recs = allRegistrations(form.id).map(withShownPaymentStatus);
      totalRows += recs.length;
      await overwriteTab(target.spreadsheetId, target.participantsTab, columnsForForm(COLUMNS, form.fieldsConfig), recs);
      const workshopSheet = loadWorkshopSheet(form);
      await overwriteTab(target.spreadsheetId, target.workshopsTab, workshopSheet.columns, workshopSheet.records);
      tabCount += 2;
    }

    // Přepíšeme také všechny aktivní synchronizované pohledové listy
    const failedViews = [];
    for (const sv of kvGet('synced_view_sheets', [])) await writeView(sv, {}, { toSheets: 0 }, failedViews);

    audit({ actor, action: 'force_push', note: `Listy v Google Sheets přepsány podle databáze (${totalRows} registrací, ${tabCount} listů)` });
    return finishRun({ rev: revAtStart, stats: { forcePush: totalRows }, started, failedViews });
  } catch (e) {
    failRun(e, revAtStart);
    throw e;
  } finally {
    running = false;
  }
}

export {
  isTransientSheetsError,
  executeWithSheetsRetry,
  getExportSheetDefaults,
  removeSyncedViewByViewId,
  updateSyncedViewConfig,
  exportViewToSheet,
};
