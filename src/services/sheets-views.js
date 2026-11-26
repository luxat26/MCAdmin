// =============================================================================
//  Synchronizace a export uložených pohledů do Google Sheets (MCAdmin DB -> Sheets)
// =============================================================================
import fs from 'node:fs';
import { config } from '../config.js';
import { db, audit, allRegistrations, kvGet, kvSet, bumpSheetsSyncRevision } from '../db.js';
import { COLUMNS, COLUMN_BY_KEY } from '../fields.js';
import { fold } from '../validate.js';
import { matchesColumnFilter } from '../domain/column-filters.js';
import { ACTOR, API, q as quoteSheetTab, enc, serviceAccountEmail, requestSheetsApi } from './sheets-client.js';

/**
 * Checks whether a registration row matches the given saved-view filters and search query.
 * @param {Record<string, any>} r
 * @param {Record<string, any>} [filters={}]
 * @param {string} [searchQuery='']
 * @returns {boolean}
 */
export function matchesViewFilters(r, filters = {}, searchQuery = '') {
  for (const [key, f] of Object.entries(filters)) {
    if (!f) continue;
    if (key.startsWith('_')) continue;
    if (!matchesColumnFilter(r, key, f)) return false;
  }

  const qtext = String(searchQuery ?? '').trim();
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
 * Automatically links pre-existing tabs in the primary Google Sheet whose names match saved views in DB.
 * @param {Array<Record<string, any>>} forms
 * @returns {Promise<void>}
 */
export async function autoDiscoverExistingSavedViewTabs(forms) {
  if (!config.sheetId) return;
  try {
    const meta = await requestSheetsApi({ method: 'GET', url: `${API}/${config.sheetId}?fields=sheets.properties` });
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
 * Phase 1 for a synced view tab (read-only): verifies tab existence and reads its current rows.
 * Never modifies the DB based on Google Sheets contents.
 * @param {Record<string, any>} sv
 * @returns {Promise<{ skipped?: boolean, removed?: boolean, actualTabName?: string, currentSheetRows?: any[][] }>}
 */
export async function inspectExportedViewSheet(sv) {
  let meta;
  try {
    meta = await requestSheetsApi({ method: 'GET', url: `${API}/${sv.spreadsheetId}?fields=sheets.properties` });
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

  const read = await requestSheetsApi({
    method: 'GET',
    url: `${API}/${sv.spreadsheetId}/values/${enc(quoteSheetTab(actualTabName))}?valueRenderOption=FORMATTED_VALUE`,
  });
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
 * Phase 3 for a synced view tab: writes filtered and sorted DB rows into the Google Sheet tab.
 * @param {{ sv: Record<string, any>, actualTabName: string, currentSheetRows?: any[][], stats?: { toSheets: number } }} [options={}]
 * @returns {Promise<void>}
 */
export async function writeToExportedViewSheet({ sv, actualTabName, currentSheetRows = [], stats } = {}) {
  const { colKeys, colDefs, rows } = evaluateViewRows(sv);
  const headerRow = colDefs.map((c) => c.label);
  const dataRows = rows.map((r) =>
    colDefs.map((c) => (c.key === 'id' ? String(r.seq_id || r.id) : String(r[c.key] ?? '')))
  );
  const expectedValues = [headerRow, ...dataRows];

  const curNorm = normalizeSheetMatrix(currentSheetRows, headerRow.length);
  const expNorm = normalizeSheetMatrix(expectedValues, headerRow.length);

  if (JSON.stringify(curNorm) !== JSON.stringify(expNorm)) {
    await requestSheetsApi({
      method: 'POST',
      url: `${API}/${sv.spreadsheetId}/values/${enc(quoteSheetTab(actualTabName))}:clear`,
      data: {},
    });
    await requestSheetsApi({
      method: 'PUT',
      url: `${API}/${sv.spreadsheetId}/values/${enc(quoteSheetTab(actualTabName) + '!A1')}?valueInputOption=RAW`,
      data: { values: expectedValues },
    });
    if (stats) stats.toSheets++;
  }

  const nextSnaps = {};
  for (const r of rows) {
    const seqId = Number(r.seq_id || r.id);
    nextSnaps[seqId] = Object.fromEntries(colKeys.map((k) => [k, String(r[k] ?? '')]));
  }
  sv.rowSnapshots = nextSnaps;
}

/**
 * Unlinks a synced Google Sheet tab when its saved view is deleted in the admin UI.
 * @param {number | string} viewId
 * @returns {void}
 */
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

/**
 * Exports selected columns and filtered rows of a view to a Google Sheet tab and registers it for one-way sync.
 * @param {{ sheetUrl?: string, tabName: string, columns: Array<{ key: string, label: string }>, rows: Array<Record<string, any>>, viewConfig?: Record<string, any> }} [options={}]
 * @returns {Promise<{ ok: boolean, spreadsheetId: string, tabName: string, sheetId: number, existed: boolean, rowsCount: number, colsCount: number, sheetUrl: string }>}
 */
export async function exportViewToSheet({ sheetUrl, tabName, columns, rows, viewConfig = {} } = {}) {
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
    meta = await requestSheetsApi({
      method: 'GET',
      url: `${API}/${spreadsheetId}?fields=sheets.properties`,
    });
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
    await requestSheetsApi({
      method: 'POST',
      url: `${API}/${spreadsheetId}/values/${enc(quoteSheetTab(actualTabName))}:clear`,
      data: {},
    });
  } else {
    const addRes = await requestSheetsApi({
      method: 'POST',
      url: `${API}/${spreadsheetId}:batchUpdate`,
      data: {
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
      },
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

  await requestSheetsApi({
    method: 'PUT',
    url: `${API}/${spreadsheetId}/values/${enc(quoteSheetTab(actualTabName) + '!A1')}?valueInputOption=RAW`,
    data: { values },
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
