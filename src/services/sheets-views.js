// =============================================================================
//  Synchronizace a export uložených pohledů do Google Sheets (MCAdmin DB -> Sheets)
// =============================================================================
import { config } from '../config.js';
import { db, tx, audit, allForms, allRegistrations, kvGet, kvSet, bumpSheetsSyncRevision } from '../db.js';
import { getUserById } from '../db/repos/users.repo.js';
import { getViewOwnerId } from '../db/repos/views.repo.js';
import { COLUMNS, COLUMN_BY_KEY } from '../fields.js';
import { fold } from '../validate.js';
import { matchesColumnFilter } from '../domain/column-filters.js';
import { withShownPaymentStatus } from '../domain/payment-status.js';
import { permissions } from '../domain/auth-policy.js';
import { canSyncViews } from '../domain/view-permissions.js';
import { isReservedSheetTab, normalizeCell } from '../domain/sheet-targets.js';
import {
  ACTOR, API, q as quoteSheetTab, enc, serviceAccountEmail, requestSheetsApi, checkServiceAccount, gridOf, replaceTabValues, enqueueSheetsJob,
} from './sheets-client.js';

/** Hlavní listy ročníků (Účastníci, Workshopy…) pohled nikdy nepřepíše (#369). */
const isEditionTab = (spreadsheetId, tabName, forms = allForms()) =>
  isReservedSheetTab({ spreadsheetId, tabName, forms, defaultSheetId: config.sheetId, defaultTab: config.sheetTab });

/**
 * Checks whether a registration row matches the given saved-view filters and search query.
 * @param {Record<string, any>} r
 * @param {Record<string, any>} [filters={}]
 * @param {string} [searchQuery='']
 * @param {string[] | null} [allowedColumns=null] Filters and search ignore all other columns (null = no restriction)
 * @returns {boolean}
 */
export function matchesViewFilters(r, filters = {}, searchQuery = '', allowedColumns = null) {
  for (const [key, f] of Object.entries(filters || {})) {
    if (!f) continue;
    if (key.startsWith('_')) continue;
    if (allowedColumns && !allowedColumns.includes(key)) continue;
    if (!matchesColumnFilter(r, key, f)) return false;
  }

  const qtext = String(searchQuery ?? '').trim();
  if (qtext) {
    const needle = fold(qtext);
    const matchesQ =
      String(r.seq_id || r.id) === qtext ||
      COLUMNS.some((c) => (!allowedColumns || allowedColumns.includes(c.key)) && fold(r[c.key] || '').includes(needle));
    if (!matchesQ) return false;
  }
  return true;
}

/**
 * Resolves the columns a synced view may use (ADR-003), or null when it must not be written.
 * The owner's current permissions win over the `allowedColumns` stored at export time.
 * @param {Record<string, any>} sv
 * @returns {string[] | null}
 */
function resolveAllowedColumns(sv) {
  const ownerId = sv.ownerUserId || getViewOwnerId(sv.viewId);
  if (ownerId) {
    const perms = permissions(getUserById(ownerId));
    return canSyncViews(perms) ? perms.columns : null;
  }
  // `needsNewExport`: a deleted question decided which rows were written, see removeCustomFieldReferences() (#357).
  if (sv.viewId || sv.needsNewExport) return null;

  // Records from before #345 exported without a saved view have no known owner. Their columns were
  // already restricted at export time, so keep syncing as long as the rows depend on nothing else.
  const exported = sv.allowedColumns || sv.columns || [];
  const dependsOnHiddenColumn = allRegistrations(Number(sv.formId) || 1).map(withShownPaymentStatus).some((r) =>
    matchesViewFilters(r, sv.filters, sv.q) !== matchesViewFilters(r, sv.filters, sv.q, exported)
  );
  return dependsOnHiddenColumn ? null : exported;
}

/**
 * Uloží do propojení jen to, co zjistil běh synchronizace. Rozhoduje aktuální stav v kv: propojení mezitím
 * zrušené nebo vedoucí na jiný list se nemění a souběžné úpravy ostatních údajů zůstanou (#370).
 */
function patchSyncedView(sv, patch) {
  tx(() => {
    const list = kvGet('synced_view_sheets', []);
    const item = list.find((x) => x.id === sv.id && x.sheetId === sv.sheetId);
    if (!item) return;
    Object.assign(item, patch);
    kvSet('synced_view_sheets', list);
  });
}

/** Zastaví zápis do listu pohledu; propojení zůstává, audit se zapíše jen jednou. */
function pauseSyncedView(sv, reason) {
  if (sv.paused) return;
  sv.paused = true;
  tx(() => {
    patchSyncedView(sv, { paused: true });
    audit({
      actor: ACTOR,
      action: 'view_sync_paused',
      note: `Synchronizace pohledu „${sv.tabName}“ je pozastavena – ${reason}`,
    });
  });
}

/** Vyhodnotí povolené sloupce a vyfiltrované/seřazené řádky pro synchronizovaný pohled. */
function evaluateViewRows(sv, allowedColumns) {
  const formId = Number(sv.formId) || 1;
  let rows = allRegistrations(formId).map(withShownPaymentStatus).filter((r) =>
    matchesViewFilters(r, sv.filters, sv.q, allowedColumns)
  );

  const colKeys = (Array.isArray(sv.columns) && sv.columns.length ? sv.columns : COLUMNS.map((c) => c.key))
    .filter((k) => COLUMN_BY_KEY[k] && allowedColumns.includes(k));

  const sort = COLUMN_BY_KEY[sv.sort] && allowedColumns.includes(sv.sort) ? sv.sort : 'id';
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

    const syncedViews = kvGet('synced_view_sheets', []);
    const unlinkedIds = new Set(kvGet('unlinked_view_sheet_ids', []));
    const savedViews = db.prepare('SELECT id, user_id, name, config FROM saved_views').all();
    let changed = false;

    for (const v of savedViews) {
      const tabLower = String(v.name || '').trim().toLowerCase();
      if (!tabLower || isEditionTab(config.sheetId, tabLower, forms)) continue;
      const props = sheetTitles.get(tabLower);
      if (!props) continue;

      const syncId = `${config.sheetId}::${tabLower}`;
      if (unlinkedIds.has(syncId)) continue;
      if (syncedViews.some((sv) => sv.id === syncId)) continue;

      let cfg = {};
      try {
        cfg = JSON.parse(v.config || '{}') || {};
      } catch {}

      const perms = permissions(getUserById(v.user_id));
      const viewColumns = Array.isArray(cfg.columns) ? cfg.columns.filter((k) => COLUMN_BY_KEY[k]) : [];
      if (!canSyncViews(perms) || viewColumns.some((k) => !perms.columns.includes(k))) continue;

      syncedViews.push({
        id: syncId,
        spreadsheetId: config.sheetId,
        tabName: props.title,
        sheetId: props.sheetId,
        viewId: v.id,
        ownerUserId: v.user_id,
        allowedColumns: [...perms.columns],
        formId: Number(cfg.formId) || 1,
        columns: Array.isArray(cfg.columns) && cfg.columns.length ? cfg.columns : [...perms.columns],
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
 * Never modifies the DB based on Google Sheets contents. A deleted tab is unlinked at once, so a later failure of the run
 * does not repeat the audit; an unreadable spreadsheet throws and the caller decides (#370).
 * @param {Record<string, any>} sv
 * @returns {Promise<{ removed?: boolean, actualTabName?: string, grid?: { sheetId: number, columnCount?: number, rowCount?: number }, currentSheetRows?: any[][] }>}
 */
export async function inspectExportedViewSheet(sv) {
  const meta = await requestSheetsApi({ method: 'GET', url: `${API}/${sv.spreadsheetId}?fields=sheets.properties` });
  const found = (meta.sheets || []).find(
    (s) => s.properties.title.toLowerCase() === String(sv.tabName || '').toLowerCase()
  );
  if (!found) {
    tx(() => {
      const list = kvGet('synced_view_sheets', []);
      const kept = list.filter((x) => x.id !== sv.id);
      if (kept.length === list.length) return;
      kvSet('synced_view_sheets', kept);
      kvSet('unlinked_view_sheet_ids', [...new Set([...kvGet('unlinked_view_sheet_ids', []), sv.id])]);
      audit({
        actor: ACTOR,
        action: 'view_sync_stopped',
        note: `List pohledu „${sv.tabName}“ byl v Google Sheets smazán – synchronizace tohoto pohledu byla ukončena.`,
      });
    });
    return { removed: true };
  }

  const actualTabName = found.properties.title;
  const link = { tabName: actualTabName, sheetId: found.properties.sheetId };
  patchSyncedView(sv, link);
  Object.assign(sv, link);

  const read = await requestSheetsApi({
    method: 'GET',
    url: `${API}/${sv.spreadsheetId}/values/${enc(quoteSheetTab(actualTabName))}?valueRenderOption=FORMATTED_VALUE`,
  });
  return { removed: false, actualTabName, grid: gridOf(found.properties), currentSheetRows: read.values ?? [] };
}

/** Rozměry listu, když je volající nezná. */
async function readTabGrid(spreadsheetId, tabName) {
  const meta = await requestSheetsApi({ method: 'GET', url: `${API}/${spreadsheetId}?fields=sheets.properties` });
  const found = (meta.sheets || []).find((s) => s.properties.title.toLowerCase() === tabName.toLowerCase());
  if (!found) throw new Error(`List „${tabName}“ v Google Sheets neexistuje.`);
  return gridOf(found.properties);
}

function normalizeSheetMatrix(rows, width) {
  return (rows || [])
    .filter((r) => Array.isArray(r) && r.some((cell) => String(cell ?? '').trim() !== ''))
    .map((r) => {
      const arr = new Array(width).fill('');
      for (let i = 0; i < width; i++) arr[i] = normalizeCell(r[i]);
      return arr;
    });
}

/**
 * Phase 3 for a synced view tab: writes filtered and sorted DB rows into the Google Sheet tab.
 * @param {{ sv: Record<string, any>, actualTabName: string, grid?: { sheetId: number, columnCount?: number, rowCount?: number }, currentSheetRows?: any[][], stats?: { toSheets: number } }} [options={}]
 * @returns {Promise<void>}
 */
export async function writeToExportedViewSheet({ sv, actualTabName, grid, currentSheetRows = [], stats } = {}) {
  if (isEditionTab(sv.spreadsheetId, actualTabName)) {
    pauseSyncedView(sv, 'list patří ročníku a pohled by ho přepsal. Vyexportujte pohled do listu s jiným názvem.');
    return;
  }
  const allowedColumns = resolveAllowedColumns(sv);
  if (!allowedColumns) {
    pauseSyncedView(sv, 'jeho vlastník nemá právo exportu nebo ho nelze určit. Obnoví ji vrácení práva nebo nový export pohledu.');
    return;
  }
  if (sv.paused) {
    delete sv.paused;
    patchSyncedView(sv, { paused: undefined });
  }

  const { colKeys, colDefs, rows } = evaluateViewRows(sv, allowedColumns);
  const headerRow = colDefs.map((c) => c.label);
  const dataRows = rows.map((r) =>
    colDefs.map((c) => (c.key === 'id' ? String(r.seq_id || r.id) : String(r[c.key] ?? '')))
  );
  const expectedValues = [headerRow, ...dataRows];

  const curNorm = normalizeSheetMatrix(currentSheetRows, headerRow.length);
  const expNorm = normalizeSheetMatrix(expectedValues, headerRow.length);

  // Sloupec odebraný z konce pohledu by po oříznutí na novou šířku v listu zůstal
  const columnLabels = new Set(COLUMNS.map((c) => c.label));
  const hasRemovedColumn = (currentSheetRows[0] || [])
    .slice(headerRow.length)
    .some((cell) => columnLabels.has(String(cell ?? '').trim()));

  if (hasRemovedColumn || JSON.stringify(curNorm) !== JSON.stringify(expNorm)) {
    await replaceTabValues({
      spreadsheetId: sv.spreadsheetId,
      tabName: actualTabName,
      grid: grid ?? await readTabGrid(sv.spreadsheetId, actualTabName),
      values: expectedValues,
    });
    if (stats) stats.toSheets++;
  }

  const nextSnaps = {};
  for (const r of rows) {
    const seqId = Number(r.seq_id || r.id);
    nextSnaps[seqId] = Object.fromEntries(colKeys.map((k) => [k, String(r[k] ?? '')]));
  }
  sv.rowSnapshots = nextSnaps;
  patchSyncedView(sv, { rowSnapshots: nextSnaps });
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
 * Propagates a re-saved view to the Google Sheet tabs linked to it and owned by the same user.
 * @param {{ viewId: number, userId: number, cfg: Record<string, any>, allowedColumns: string[] }} options
 * @returns {boolean} true when a linked tab was updated
 */
export function updateSyncedViewConfig({ viewId, userId, cfg, allowedColumns }) {
  const syncedViews = kvGet('synced_view_sheets', []);
  let updated = false;
  for (const sv of syncedViews) {
    // Records from before #345 have no ownerUserId; they belong to the owner of the view.
    if (Number(sv.viewId) !== viewId || (sv.ownerUserId ?? userId) !== userId) continue;
    sv.ownerUserId = userId;
    sv.allowedColumns = [...allowedColumns];
    if (cfg.formId) sv.formId = Number(cfg.formId);
    if (Array.isArray(cfg.columns) && cfg.columns.length) sv.columns = cfg.columns;
    if (cfg.filters !== undefined) sv.filters = cfg.filters;
    if (cfg.q !== undefined) sv.q = cfg.q;
    if (cfg.sortBy) sv.sort = cfg.sortBy;
    if (cfg.sortDir) sv.dir = cfg.sortDir;
    updated = true;
  }
  if (updated) kvSet('synced_view_sheets', syncedViews);
  return updated;
}

/**
 * Exports selected columns and filtered rows of a view to a Google Sheet tab and registers it for one-way sync.
 * Waits for a running synchronization, because both write to the same tabs (#370).
 * @param {{ sheetUrl?: string, tabName: string, columns: Array<{ key: string, label: string }>, rows: Array<Record<string, any>>, viewConfig?: Record<string, any> }} [options={}]
 * @returns {Promise<{ ok: boolean, spreadsheetId: string, tabName: string, sheetId: number, existed: boolean, rowsCount: number, colsCount: number, sheetUrl: string }>}
 */
export function exportViewToSheet(options) {
  return enqueueSheetsJob(() => exportView(options));
}

async function exportView({ sheetUrl, tabName, columns, rows, viewConfig = {} } = {}) {
  const credentials = checkServiceAccount();
  if (!credentials.ok) throw new Error(`${credentials.reason}.`);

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
  if (isEditionTab(spreadsheetId, cleanTab)) {
    throw new Error(`List „${cleanTab}“ patří ročníku a export pohledu by ho přepsal. Zvolte jiný název listu.`);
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
  let grid = {};

  if (found) {
    actualTabName = found.properties.title;
    targetSheetId = found.properties.sheetId;
    grid = gridOf(found.properties);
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
      grid = gridOf(props);
    }
  }

  const headerRow = columns.map((c) => c.label);
  const dataRows = rows.map((r) => columns.map((c) => String(r[c.key] ?? '')));
  const values = [headerRow, ...dataRows];

  await replaceTabValues({ spreadsheetId, tabName: actualTabName, grid, values });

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
    ownerUserId: viewConfig.ownerUserId ?? null,
    allowedColumns: viewConfig.allowedColumns ?? colKeys,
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
