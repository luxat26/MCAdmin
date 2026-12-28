// =============================================================================
//  Layer 1 Data Repository: Číselníky – řádky (epic #102).
//  Validace typů a unikátnosti, kontrola odkazů, archivace a mazání.
//  Každý zápis běží v tx() a jde do auditu (`catalog_change`).
// =============================================================================

import { db, tx } from '../../db.js';
import { nowLocal } from '../../validate.js';
import { CatalogError, buildRowData, findUniqueViolation } from '../../domain/catalog-values.js';
import {
  auditCatalogChange, listColumns, listRows, mapRow, requireCatalog,
} from './catalogs.repo.js';
import { listedAttachmentIds, releaseCatalogAttachments } from './catalog-attachments.repo.js';

/** Čitelný název řádku pro hlášky (první vyplněný textový povinný sloupec). */
function rowLabel(columns, row) {
  const col = columns.find((c) => c.required && c.type === 'text' && row.data[c.key])
    || columns.find((c) => c.type === 'text' && row.data[c.key]);
  return col ? String(row.data[col.key]) : `#${row.id}`;
}

function requireRow(catalogId, rowId) {
  const r = db.prepare('SELECT * FROM catalog_rows WHERE id = ? AND catalog_id = ?').get(Number(rowId), catalogId);
  if (!r) throw new CatalogError('Záznam nebyl nalezen.', 404);
  return mapRow(r);
}

/**
 * Ověří, že odkazy míří na existující řádky správné cílové tabulky a že nově přidaný odkaz
 * nevede na archivovaný řádek. Dosavadní odkaz (cíl archivovaný později) zůstává platný.
 * `allowedArchivedIds` = archivované řádky, na které se odkázat smí (lektor v portálu sám na sebe).
 */
function assertLinksExist(columns, data, previous, allowedArchivedIds) {
  for (const c of columns.filter((x) => x.type === 'link' && x.linkCatalogId)) {
    const ids = c.multi ? (data[c.key] || []) : (data[c.key] ? [data[c.key]] : []);
    if (!ids.length) continue;
    const placeholders = ids.map(() => '?').join(',');
    const found = db.prepare(`SELECT id, archived_at FROM catalog_rows WHERE catalog_id = ? AND id IN (${placeholders})`).all(c.linkCatalogId, ...ids);
    if (found.length !== ids.length) throw new CatalogError(`„${c.label}“ odkazuje na záznam, který neexistuje.`);
    const kept = new Set([previous?.[c.key] ?? []].flat().concat(allowedArchivedIds));
    if (found.some((r) => r.archived_at && !kept.has(r.id))) {
      throw new CatalogError(`„${c.label}“ odkazuje na archivovaný záznam. Vyberte jiný, nebo ho nejdřív obnovte.`);
    }
  }
}

function assertUnique(catalog, columns, data, exceptRowId = 0) {
  const others = listRows(catalog.id).filter((r) => r.id !== exceptRowId);
  const keys = findUniqueViolation(catalog.uniqueKeys, data, others);
  if (keys) {
    const labels = keys.map((k) => `„${columns.find((c) => c.key === k)?.label || k}“`).join(' + ');
    throw new CatalogError(`Záznam se stejnou hodnotou ${labels} už v tabulce „${catalog.name}“ je.`, 409);
  }
}

function prepareData(catalog, columns, input, previous, exceptRowId, allowedArchivedIds = []) {
  const { data, errors } = buildRowData(columns, input || {}, previous);
  if (errors.length) throw new CatalogError(errors.join(' '));
  assertLinksExist(columns, data, previous, allowedArchivedIds);
  assertUnique(catalog, columns, data, exceptRowId);
  return data;
}

/**
 * Přidá řádek na konec tabulky.
 * @param {number|string} catalogId
 * @param {Record<string, unknown>} input
 * @param {string} actor
 * @param {{ formId?: number, allowedArchivedIds?: number[] }} [options={}]
 */
export function createRow(catalogId, input, actor, { formId, allowedArchivedIds = [] } = {}) {
  return tx(() => {
    const catalog = requireCatalog(catalogId, { formId });
    const columns = listColumns(catalog.id);
    const data = prepareData(catalog, columns, input, null, 0, allowedArchivedIds);
    const now = nowLocal();
    const order = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM catalog_rows WHERE catalog_id = ?').get(catalog.id).m + 10;
    const id = Number(db.prepare('INSERT INTO catalog_rows (catalog_id, data, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(catalog.id, JSON.stringify(data), order, now, now).lastInsertRowid);
    const row = requireRow(catalog.id, id);
    auditCatalogChange({ actor, catalog, note: `přidán záznam „${rowLabel(columns, row)}“`, after: { id, data } });
    return row;
  });
}

/** Upraví řádek; nevyplněné sloupce zůstanou beze změny. Přílohy odebrané ze seznamu řádku smaže (#354). */
export function updateRow(catalogId, rowId, input, actor, { formId } = {}) {
  return tx(() => {
    const catalog = requireCatalog(catalogId, { formId });
    const columns = listColumns(catalog.id);
    const before = requireRow(catalog.id, rowId);
    const data = prepareData(catalog, columns, input, before.data, before.id);
    db.prepare('UPDATE catalog_rows SET data = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(data), nowLocal(), before.id);
    const row = requireRow(catalog.id, before.id);
    auditCatalogChange({ actor, catalog, note: `upraven záznam „${rowLabel(columns, row)}“`, before: { id: before.id, data: before.data }, after: { id: row.id, data } });
    // Jen dosud uvedené přílohy: soubor nahraný k řádku, ale lektorem ještě neuložený, zůstává.
    const kept = listedAttachmentIds(catalog.slug, data);
    const dropped = [...listedAttachmentIds(catalog.slug, before.data)].filter((id) => !kept.has(id));
    releaseCatalogAttachments({ ownerRowIds: [row.id], attachmentIds: dropped, actor });
    return row;
  });
}

/** Archivuje nebo obnoví řádek (archivovaný zmizí z nabídek, data zůstanou). */
export function setRowArchived(catalogId, rowId, archived, actor, { formId, ignoreRoomConflictIds = [] } = {}) {
  return tx(() => {
    const catalog = requireCatalog(catalogId, { formId });
    const columns = listColumns(catalog.id);
    const before = requireRow(catalog.id, rowId);
    if (!archived && catalog.slug === 'workshop_terms' && before.archived && before.data?.room && before.data?.block) {
      const ignored = new Set(ignoreRoomConflictIds);
      const roomTaken = listRows(catalog.id).some(
        (r) => !r.archived && r.id !== before.id && !ignored.has(r.id)
          && Number(r.data?.block) === Number(before.data.block)
          && Number(r.data?.room) === Number(before.data.room),
      );
      if (roomTaken) updateRow(catalog.id, before.id, { room: null }, actor);
    }
    const stamp = archived ? (before.archivedAt || nowLocal()) : '';
    db.prepare('UPDATE catalog_rows SET archived_at = ?, updated_at = ? WHERE id = ?').run(stamp, nowLocal(), before.id);
    auditCatalogChange({ actor, catalog, note: `${archived ? 'archivován' : 'obnoven'} záznam „${rowLabel(columns, before)}“`, before: { id: before.id, archivedAt: before.archivedAt }, after: { id: before.id, archivedAt: stamp } });
    return requireRow(catalog.id, before.id);
  });
}

/**
 * Kde všude se řádek používá (odkazy z jiných tabulek, včetně archivovaných řádků).
 * Vrací jen počty, žádná jména účastníků (ADR-003).
 * @returns {Array<{ catalogId: number, catalogName: string, columnLabel: string, count: number }>}
 */
export function getRowUsage(catalogId, rowId, { formId } = {}) {
  const catalog = requireCatalog(catalogId, { formId });
  const row = requireRow(catalog.id, rowId);
  const linkCols = db.prepare(`
    SELECT k.key, k.label, k.link_multi, c.id AS catalog_id, c.name AS catalog_name
    FROM catalog_columns k JOIN catalogs c ON c.id = k.catalog_id
    WHERE k.type = 'link' AND k.link_catalog_id = ?
  `).all(catalog.id);
  const usage = [];
  for (const lc of linkCols) {
    const count = listRows(lc.catalog_id).filter((r) => {
      const v = r.data[lc.key];
      return lc.link_multi ? Array.isArray(v) && v.includes(row.id) : v === row.id;
    }).length;
    if (count) usage.push({ catalogId: lc.catalog_id, catalogName: lc.catalog_name, columnLabel: lc.label, count });
  }
  return usage;
}

/** Smaže nepoužívaný řádek i s jeho přílohami; použitý je potřeba archivovat. Snapshot jde do auditu. */
export function deleteRow(catalogId, rowId, actor, { formId } = {}) {
  return tx(() => {
    const catalog = requireCatalog(catalogId, { formId });
    const columns = listColumns(catalog.id);
    const row = requireRow(catalog.id, rowId);
    const usage = getRowUsage(catalog.id, row.id);
    if (usage.length) {
      const where = usage.map((u) => `${u.count}× v tabulce „${u.catalogName}“`).join(', ');
      throw new CatalogError(`„${rowLabel(columns, row)}“ se používá (${where}). Můžete ho archivovat.`, 409);
    }
    db.prepare('DELETE FROM catalog_rows WHERE id = ?').run(row.id);
    auditCatalogChange({ actor, catalog, note: `smazán záznam „${rowLabel(columns, row)}“`, before: { id: row.id, data: row.data } });
    releaseCatalogAttachments({ ownerRowIds: [row.id], actor });
    return { ok: true };
  });
}
