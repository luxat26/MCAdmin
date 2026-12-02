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
import { db, audit, allRegistrations, allForms, kvGet, kvSet, getSheetsSyncRevision, bumpSheetsSyncRevision } from './db.js';
import { insertServiceLog } from './db/repos/service-log.repo.js';
import { COLUMNS, columnsForForm } from './fields.js';
import { nowLocal } from './validate.js';
import {
  API, q, colLetter, enc, checkSheetsConfig, serviceAccountEmail,
  isTransientSheetsError, executeWithSheetsRetry, requestSheetsApi, ensureTabByName, ensureCustomTab, getExportSheetDefaults,
} from './services/sheets-client.js';
import {
  matchesViewFilters, autoDiscoverExistingSavedViewTabs, inspectExportedViewSheet,
  writeToExportedViewSheet, removeSyncedViewByViewId, exportViewToSheet,
} from './services/sheets-views.js';

let running = false;
let rerun = false;
let rerunForce = false;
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

const rowValues = (rec, colIdx, width) => {
  const arr = new Array(width).fill('');
  arr[colIdx.ID] = String(rec.seq_id || rec.id);
  for (const c of COLUMNS) if (colIdx[c.key] !== undefined) arr[colIdx[c.key]] = rec[c.key] ?? '';
  return arr;
};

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
 * @param {{ header?: string[], rows?: any[][], formRecs?: Array<Record<string, any>>, columns?: Array<{ key: string, label: string }>, deletedSeqSet?: Set<number>, deletedGlobalIds?: Set<number>, isPrimaryForm?: boolean, tabName?: string }} [options={}]
 * @returns {{ header: string[], cellWrites: Array<{ range: string, values: any[][] }>, rowsToDelete: number[], toAppend: any[][], statsDelta: { toSheets: number, appended: number, deletedRows: number } }}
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
  const read = await requestSheetsApi({
    method: 'GET',
    url: `${API}/${config.sheetId}/values/${enc(q(tabName))}?valueRenderOption=FORMATTED_VALUE`,
  });
  const rows = read.values ?? [];

  const formRecs = allRegistrations(form.id);
  const deletedSeqSet = new Set(kvGet(`deleted_seq_form_${form.id}`, []).map(Number));

  const plan = planOneWayTabSync({
    header: rows[0] ?? [],
    rows,
    formRecs,
    columns: columnsForForm(COLUMNS, form.fieldsConfig),
    deletedSeqSet,
    deletedGlobalIds,
    isPrimaryForm: form.id === 1,
    tabName,
  });

  stats.toSheets += plan.statsDelta.toSheets;
  stats.appended += plan.statsDelta.appended;

  // ---- zápisy do Sheets pro tento list: buňky -> mazání řádků -> přidání řádků ----
  for (let i = 0; i < plan.cellWrites.length; i += 500) {
    await requestSheetsApi({
      method: 'POST',
      url: `${API}/${config.sheetId}/values:batchUpdate`,
      data: {
        valueInputOption: 'RAW',
        data: plan.cellWrites.slice(i, i + 500),
      },
    });
  }
  if (plan.rowsToDelete.length) {
    const requests = [...plan.rowsToDelete]
      .sort((a, b) => b - a)
      .map((idx) => ({ deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: idx, endIndex: idx + 1 } } }));
    await requestSheetsApi({
      method: 'POST',
      url: `${API}/${config.sheetId}:batchUpdate`,
      data: { requests },
    });
    stats.deletedRows += plan.rowsToDelete.length;
  }
  if (plan.toAppend.length) {
    await requestSheetsApi({
      method: 'POST',
      url: `${API}/${config.sheetId}/values/${enc(q(tabName) + '!A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      data: { values: plan.toAppend },
    });
  }
}

/**
 * Runs one one-way synchronization pass (MCAdmin DB -> Google Sheets for main tabs and saved views).
 * @param {{ force?: boolean }} [options={}]
 * @returns {Promise<Record<string, any>>}
 */
export async function runSync({ force = true } = {}) {
  const cfg = checkSheetsConfig();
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
        await writeToExportedViewSheet({
          sv,
          actualTabName: readState.actualTabName,
          currentSheetRows: readState.currentSheetRows,
          stats,
        });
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
      details: e.stack || String(e),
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

/**
 * Overwrites all tabs in Google Sheets to match the MCAdmin database and active synced views.
 * @param {string} actor
 * @returns {Promise<Record<string, any>>}
 */
export async function forcePush(actor) {
  const cfg = checkSheetsConfig();
  if (!cfg.ok) throw new Error(cfg.reason);
  while (running) await new Promise((r) => setTimeout(r, 200));
  running = true;
  try {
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

      // List ročníku obsahuje jen sloupce, které ročník používá (#196).
      const formCols = columnsForForm(COLUMNS, f.fieldsConfig);
      const headers = ['ID', ...formCols.map((c) => c.label)];
      const colIdx = { ID: 0 };
      formCols.forEach((c, i) => (colIdx[c.key] = i + 1));
      const values = [headers, ...recs.map((r) => rowValues(r, colIdx, headers.length))];
      await requestSheetsApi({
        method: 'POST',
        url: `${API}/${config.sheetId}/values/${enc(q(tabName))}:clear`,
        data: {},
      });
      await requestSheetsApi({
        method: 'PUT',
        url: `${API}/${config.sheetId}/values/${enc(q(tabName) + '!A1')}?valueInputOption=RAW`,
        data: { values },
      });
    }

    // Přepíšeme také všechny aktivní synchronizované pohledové listy
    const syncedViews = kvGet('synced_view_sheets', []);
    for (const sv of syncedViews) {
      try {
        await writeToExportedViewSheet({
          sv,
          actualTabName: sv.tabName,
          currentSheetRows: [],
          stats: { toSheets: 0 },
        });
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

export {
  isTransientSheetsError,
  executeWithSheetsRetry,
  ensureCustomTab,
  getExportSheetDefaults,
  matchesViewFilters,
  removeSyncedViewByViewId,
  exportViewToSheet,
};
