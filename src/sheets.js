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
  isTransientSheetsError, executeWithSheetsRetry, requestSheetsApi, ensureTabByName, ensureGridColumns, getExportSheetDefaults,
} from './services/sheets-client.js';
import { resolveFormSheetTarget, buildWorkshopSheet } from './domain/sheet-targets.js';
import { findCatalog, listColumns, listRows } from './db/repos/catalogs.repo.js';
import { listLecturerEmailsByRowIds } from './db/repos/lecturer-portal.repo.js';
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
    dirty: getSheetsSyncRevision() > (Number(syncStatus.lastSyncedRev) || 0),
  };
}

/** Přepíše celý list hlavičkou a záznamy (klíč řádku = sloupec ID). */
async function overwriteTab(spreadsheetId, tabName, columns, records) {
  const grid = await ensureTabByName(spreadsheetId, tabName);
  const headers = ['ID', ...columns.map((c) => c.label)];
  const values = [headers, ...records.map((r) => [String(r.seq_id || r.id), ...columns.map((c) => r[c.key] ?? '')])];
  await ensureGridColumns(spreadsheetId, grid, headers.length);
  await requestSheetsApi({ method: 'POST', url: `${API}/${spreadsheetId}/values/${enc(q(tabName))}:clear`, data: {} });
  await requestSheetsApi({ method: 'PUT', url: `${API}/${spreadsheetId}/values/${enc(q(tabName) + '!A1')}?valueInputOption=RAW`, data: { values } });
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
async function syncTab({ spreadsheetId, tabName, columns, records, deletedSeqSet = new Set(), deletedGlobalIds = new Set(), isPrimaryForm = false }, stats) {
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
    deletedSeqSet,
    deletedGlobalIds,
    isPrimaryForm,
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
async function syncFormTabs(form, target, deletedGlobalIds, stats) {
  await syncTab({
    spreadsheetId: target.spreadsheetId,
    tabName: target.participantsTab,
    columns: columnsForForm(COLUMNS, form.fieldsConfig),
    records: allRegistrations(form.id),
    deletedSeqSet: new Set(kvGet(`deleted_seq_form_${form.id}`, []).map(Number)),
    deletedGlobalIds,
    isPrimaryForm: form.id === 1,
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
    const targets = formSheetTargets();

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

    // FÁZE 2: Jednosměrný push ročníků s vlastní tabulkou (MCAdmin DB -> Účastníci + Workshopy, #230)
    for (const { form, target } of targets) {
      await syncFormTabs(form, target, deletedGlobalIds, stats);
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
    let totalRows = 0;
    let tabCount = 0;
    for (const { form, target } of formSheetTargets()) {
      // List ročníku obsahuje jen sloupce, které ročník používá (#196).
      const recs = allRegistrations(form.id);
      totalRows += recs.length;
      await overwriteTab(target.spreadsheetId, target.participantsTab, columnsForForm(COLUMNS, form.fieldsConfig), recs);
      const workshopSheet = loadWorkshopSheet(form);
      await overwriteTab(target.spreadsheetId, target.workshopsTab, workshopSheet.columns, workshopSheet.records);
      tabCount += 2;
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

    audit({ actor, action: 'force_push', note: `Listy v Google Sheets přepsány podle databáze (${totalRows} registrací, ${tabCount} listů)` });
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
  getExportSheetDefaults,
  matchesViewFilters,
  removeSyncedViewByViewId,
  exportViewToSheet,
};
