// =============================================================================
//  Layer 1 Data Repository: Číselníky – tabulky a sloupce (epic #102).
//  Řádky řeší catalog-rows.repo.js. Každý zápis běží v tx() a jde do auditu
//  jako akce `catalog_change` (Time-Travel ji nevrací, ADR-002).
// =============================================================================

import { db, tx, audit, kvGet } from '../../db.js';
import { FIELDS } from '../../fields.js';
import { fold, nowLocal } from '../../validate.js';
import {
  CATALOG_COLUMN_TYPES, CATALOG_TYPE_LABELS, CatalogError, makeColumnKey,
} from '../../domain/catalog-values.js';
import {
  LECTURER_PORTAL_CATALOG_SLUGS, buildDefaultLecturerPortalSchema,
} from '../../domain/lecturer-portal-schema.js';
import { appendRowAliases, rewriteFieldValue } from './catalog-migration.repo.js';

const parseJson = (text, fallback) => {
  try { return JSON.parse(text); } catch { return fallback; }
};

function requireValidFormId(formId) {
  const numFormId = Number(formId);
  if (!Number.isInteger(numFormId) || numFormId <= 0) {
    throw new CatalogError('Chybí platné formId.', 400);
  }
  return numFormId;
}

/** Je to ID číselníku (a ne slug)? */
export const isCatalogId = (idOrSlug) => /^\d+$/.test(String(idOrSlug));

function mapCatalog(r) {
  return {
    id: r.id,
    formId: r.form_id,
    slug: r.slug,
    name: r.name,
    group: r.group_name,
    isSystem: !!r.is_system,
    uniqueKeys: parseJson(r.unique_keys, []),
    sortOrder: r.sort_order,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapColumn(r) {
  return {
    id: r.id,
    catalogId: r.catalog_id,
    key: r.key,
    label: r.label,
    type: r.type,
    options: parseJson(r.options, []),
    linkCatalogId: r.link_catalog_id ?? null,
    multi: !!r.link_multi,
    locked: !!r.is_locked,
    required: !!r.is_required,
    sortOrder: r.sort_order,
  };
}

export function mapRow(r) {
  return {
    id: r.id,
    catalogId: r.catalog_id,
    data: parseJson(r.data, {}),
    aliases: parseJson(r.aliases, {}),
    sortOrder: r.sort_order,
    archived: Boolean(r.archived_at),
    archivedAt: r.archived_at || '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/**
 * Zapíše změnu číselníku do audit logu (volat uvnitř tx()).
 * @param {{ actor: string, catalog: { formId: number, slug: string, name: string }, note: string, before?: unknown, after?: unknown }} entry
 */
export function auditCatalogChange({ actor, catalog, note, before = null, after = null }) {
  audit({
    actor,
    action: 'catalog_change',
    field: `catalog:${catalog.formId}:${catalog.slug}`,
    oldValue: before === null ? null : JSON.stringify(before),
    newValue: after === null ? null : JSON.stringify(after),
    note: `Číselník „${catalog.name}“: ${note}`,
  });
}

/**
 * Vyhledá číselník podle ID nebo podle slugu (ten vyžaduje platné formId).
 * Je-li formId zadané, najde ho i podle ID jen v tomto ročníku.
 * @param {number|string} idOrSlug
 * @param {{ formId?: number }} [options={}]
 * @returns {ReturnType<typeof mapCatalog> | null}
 */
export function findCatalog(idOrSlug, { formId } = {}) {
  const byId = isCatalogId(idOrSlug);
  const numFormId = byId && (formId === undefined || formId === null) ? null : requireValidFormId(formId);
  if (byId) {
    const r = db.prepare('SELECT * FROM catalogs WHERE id = ?').get(Number(idOrSlug));
    return r && (numFormId === null || r.form_id === numFormId) ? mapCatalog(r) : null;
  }
  const r = db.prepare('SELECT * FROM catalogs WHERE form_id = ? AND slug = ?').get(numFormId, String(idOrSlug));
  return r ? mapCatalog(r) : null;
}

/**
 * Načte číselník nebo vyhodí 404 CatalogError.
 * @param {number|string} idOrSlug
 * @param {{ formId?: number }} [opts={}]
 */
export function requireCatalog(idOrSlug, opts = {}) {
  const c = findCatalog(idOrSlug, opts);
  if (!c) throw new CatalogError('Číselník nebyl nalezen.', 404);
  return c;
}

export function listColumns(catalogId) {
  return db.prepare('SELECT * FROM catalog_columns WHERE catalog_id = ? ORDER BY sort_order, id').all(catalogId).map(mapColumn);
}

export function listRows(catalogId, { includeArchived = true } = {}) {
  const sql = includeArchived
    ? 'SELECT * FROM catalog_rows WHERE catalog_id = ? ORDER BY sort_order, id'
    : "SELECT * FROM catalog_rows WHERE catalog_id = ? AND archived_at = '' ORDER BY sort_order, id";
  return db.prepare(sql).all(catalogId).map(mapRow);
}

/** Přehled všech číselníků daného ročníku s počty řádků. */
export function listCatalogs(formId) {
  const numFormId = requireValidFormId(formId);
  return db.prepare(`
    SELECT c.*,
      (SELECT COUNT(*) FROM catalog_rows r WHERE r.catalog_id = c.id AND r.archived_at = '') AS active_rows,
      (SELECT COUNT(*) FROM catalog_rows r WHERE r.catalog_id = c.id AND r.archived_at != '') AS archived_rows,
      (SELECT COUNT(*) FROM catalog_columns k WHERE k.catalog_id = c.id) AS column_count
    FROM catalogs c
    WHERE c.form_id = ?
    ORDER BY c.sort_order, c.id
  `).all(numFormId).map((r) => ({
    ...mapCatalog(r),
    activeRows: r.active_rows,
    archivedRows: r.archived_rows,
    columnCount: r.column_count,
  }));
}

/** Číselník včetně sloupců a řádků. */
export function getCatalogDetail(idOrSlug, { includeArchived = true, formId } = {}) {
  const catalog = requireCatalog(idOrSlug, { formId });
  return { ...catalog, columns: listColumns(catalog.id), rows: listRows(catalog.id, { includeArchived }) };
}

function cleanName(value, what) {
  const name = String(value ?? '').trim().slice(0, 80);
  if (!name) throw new CatalogError(`Zadejte název ${what}.`);
  return name;
}

function assertNameFree(name, formId, exceptId = 0) {
  const dup = db.prepare('SELECT id FROM catalogs WHERE form_id = ? AND lower(name) = lower(?) AND id != ?').get(formId, name, exceptId);
  if (dup) throw new CatalogError(`Tabulka „${name}“ už existuje.`, 409);
}

function loadFormFieldsConfig(formId) {
  const row = db.prepare('SELECT fields_config FROM forms WHERE id = ?').get(Number(formId));
  if (!row?.fields_config) return {};
  const parsed = parseJson(row.fields_config, {});
  return parsed && typeof parsed === 'object' ? parsed : {};
}

function activeCatalogSourceForField(field, fieldsConfig) {
  const ov = fieldsConfig?.[field.key];
  if (ov?.deleted) return null;
  if (ov?.optionsSource === 'manual') return null;
  const src = ov?.catalogSource !== undefined ? ov.catalogSource : field.catalogSource;
  return src && typeof src === 'object' && src.catalog ? src : null;
}

/** Otázky formuláře, které berou možnosti z daného sloupce číselníku. */
function formFieldsBoundTo(catalog, columnKey) {
  const fieldsConfig = loadFormFieldsConfig(catalog.formId);
  return FIELDS.filter((f) => {
    const src = activeCatalogSourceForField(f, fieldsConfig);
    return src?.catalog === catalog.slug && (src?.column || 'name') === columnKey;
  });
}

/**
 * Založí vlastní tabulku v daném ročníku s jedním povinným sloupcem „Název“.
 * @param {{ name: string, group?: string }} input
 * @param {string} actor
 * @param {{ formId?: number }} [options={}]
 */
export function createCatalog(input, actor, { formId } = {}) {
  const numFormId = requireValidFormId(formId);
  const name = cleanName(input?.name, 'tabulky');
  const group = String(input?.group ?? '').trim().slice(0, 40) || 'Vlastní';
  return tx(() => {
    assertNameFree(name, numFormId);
    const now = nowLocal();
    const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM catalogs WHERE form_id = ?').get(numFormId).m;
    const slug = `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const id = Number(db.prepare(`
      INSERT INTO catalogs (form_id, slug, name, group_name, is_system, unique_keys, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, '[["name"]]', ?, ?, ?)
    `).run(numFormId, slug, name, group, maxOrder + 10, now, now).lastInsertRowid);
    db.prepare(`
      INSERT INTO catalog_columns (catalog_id, key, label, type, is_locked, is_required, sort_order)
      VALUES (?, 'name', 'Název', 'text', 1, 1, 10)
    `).run(id);
    const catalog = findCatalog(id);
    auditCatalogChange({ actor, catalog, note: 'vytvořena tabulka', after: { name, group } });
    return getCatalogDetail(id);
  });
}

/** Přejmenuje tabulku nebo změní její skupinu. */
export function updateCatalog(id, input, actor, { formId } = {}) {
  return tx(() => {
    const catalog = requireCatalog(id, { formId });
    const name = input?.name !== undefined ? cleanName(input.name, 'tabulky') : catalog.name;
    const group = input?.group !== undefined ? String(input.group).trim().slice(0, 40) : catalog.group;
    assertNameFree(name, catalog.formId, catalog.id);
    db.prepare('UPDATE catalogs SET name = ?, group_name = ?, updated_at = ? WHERE id = ?').run(name, group, nowLocal(), catalog.id);
    auditCatalogChange({ actor, catalog: { ...catalog, name }, note: 'upravena tabulka', before: { name: catalog.name, group: catalog.group }, after: { name, group } });
    return getCatalogDetail(catalog.id);
  });
}

/** Smaže vlastní tabulku; systémovou ani odkazovanou smazat nejde. Snapshot jde do auditu. */
export function deleteCatalog(id, actor, { formId } = {}) {
  return tx(() => {
    const detail = getCatalogDetail(id, { formId });
    if (detail.isSystem) throw new CatalogError('Systémovou tabulku nelze smazat.', 409);
    const linked = db.prepare(`
      SELECT c.name FROM catalog_columns k JOIN catalogs c ON c.id = k.catalog_id
      WHERE k.link_catalog_id = ? AND k.catalog_id != ?
    `).all(detail.id, detail.id);
    if (linked.length) {
      throw new CatalogError(`Na tabulku odkazuje: ${[...new Set(linked.map((l) => l.name))].join(', ')}. Nejdřív odeberte ty sloupce.`, 409);
    }
    const fieldsConfig = loadFormFieldsConfig(detail.formId);
    const linkedFields = FIELDS.filter((f) => activeCatalogSourceForField(f, fieldsConfig)?.catalog === detail.slug);
    if (linkedFields.length) {
      throw new CatalogError(`Na tabulku je napojená otázka formuláře (${linkedFields.map((f) => `„${f.label}“`).join(', ')}). Nejdřív u ní změňte zdroj možností.`, 409);
    }
    db.prepare('DELETE FROM catalogs WHERE id = ?').run(detail.id);
    auditCatalogChange({ actor, catalog: detail, note: 'smazána tabulka', before: detail });
    return { ok: true };
  });
}

function requireColumn(catalogId, columnId) {
  const r = db.prepare('SELECT * FROM catalog_columns WHERE id = ? AND catalog_id = ?').get(Number(columnId), catalogId);
  if (!r) throw new CatalogError('Sloupec nebyl nalezen.', 404);
  return mapColumn(r);
}

/** Pole lektorského portálu napojená na sloupec (schéma čte přímo z kv daného ročníku). */
function portalFieldsBoundTo(formId, catalogSlug, columnKey) {
  const stored = kvGet(`lecturer_portal_schema:${Number(formId)}`, null)?.fields;
  const fields = Array.isArray(stored) ? stored : buildDefaultLecturerPortalSchema().fields;
  return fields.filter((f) => LECTURER_PORTAL_CATALOG_SLUGS[f.entity] === catalogSlug && f.key === columnKey);
}

const portalFieldNames = (fields) => fields.map((f) => `„${f.label?.cs || f.key}“`).join(', ');

function cleanOptions(options) {
  const list = Array.isArray(options) ? options : String(options ?? '').split(',');
  return [...new Set(list.map((o) => String(o).trim().slice(0, 80)).filter(Boolean))];
}

/**
 * Přidá vlastní sloupec.
 * @param {number|string} catalogId
 * @param {{ label: string, type: string, options?: string[]|string, linkCatalogId?: number, multi?: boolean }} input
 * @param {string} actor
 * @param {{ formId?: number }} [options={}]
 */
export function createColumn(catalogId, input, actor, { formId } = {}) {
  return tx(() => {
    const catalog = requireCatalog(catalogId, { formId });
    const label = cleanName(input?.label, 'sloupce');
    const type = String(input?.type ?? 'text');
    if (!CATALOG_COLUMN_TYPES.includes(type)) throw new CatalogError('Neznámý typ sloupce.');
    const columns = listColumns(catalog.id);
    if (columns.some((c) => c.label.toLowerCase() === label.toLowerCase())) throw new CatalogError(`Sloupec „${label}“ už v tabulce je.`, 409);
    const options = type === 'select' ? cleanOptions(input?.options) : [];
    if (type === 'select' && !options.length) throw new CatalogError('Výběr potřebuje alespoň jednu možnost.');
    let linkId = null;
    if (type === 'link') {
      const rawLink = input?.linkCatalogId ?? '';
      if (!rawLink) throw new CatalogError('Vyberte tabulku, na kterou má sloupec odkazovat.');
      // ID hledá ve všech ročnících, aby cizí tabulka dostala srozumitelnou chybu níže.
      const target = findCatalog(rawLink, isCatalogId(rawLink) ? {} : { formId: catalog.formId });
      if (!target) throw new CatalogError('Vyberte tabulku, na kterou má sloupec odkazovat.');
      if (target.formId !== catalog.formId) {
        throw new CatalogError('Sloupec může odkazovat jen na tabulku ze stejného ročníku.', 400);
      }
      linkId = target.id;
    }
    const key = makeColumnKey(label, columns.map((c) => c.key));
    const order = (columns.at(-1)?.sortOrder || 0) + 10;
    db.prepare(`
      INSERT INTO catalog_columns (catalog_id, key, label, type, options, link_catalog_id, link_multi, is_locked, is_required, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
    `).run(catalog.id, key, label, type, JSON.stringify(options), linkId, type === 'link' && input?.multi ? 1 : 0, order);
    db.prepare('UPDATE catalogs SET updated_at = ? WHERE id = ?').run(nowLocal(), catalog.id);
    auditCatalogChange({ actor, catalog, note: `přidán sloupec „${label}“ (${CATALOG_TYPE_LABELS[type]})`, after: { key, label, type, options, linkCatalogId: linkId } });
    return getCatalogDetail(catalog.id);
  });
}

/**
 * Přepíše hodnoty lišící se od nové možnosti jen velikostí písmen nebo diakritikou na nový zápis:
 * v řádcích (starý zápis zůstane jako alias) a při zapnutých číselnících i v registracích ročníku.
 * Zbytek kódu porovnává diakritiku přesně, starý zápis by už nenašel. Volat uvnitř tx().
 */
function respellOptionValues({ catalog, column, rows, fields, actor }) {
  const respelled = new Map();
  const update = db.prepare('UPDATE catalog_rows SET data = ?, updated_at = ? WHERE id = ?');
  for (const { row, to } of rows) {
    const from = row.data[column.key];
    update.run(JSON.stringify({ ...row.data, [column.key]: to }), nowLocal(), row.id);
    appendRowAliases(row.id, column.key, [from]);
    respelled.set(from, to);
  }
  if (kvGet('catalogs_live', false) !== true) return;
  const cascade = [];
  for (const [from, to] of respelled) {
    for (const f of fields) {
      const ids = rewriteFieldValue(f.key, from, to, { formId: catalog.formId });
      if (ids.length) cascade.push({ field: f.key, from, to, count: ids.length, ids });
    }
  }
  if (!cascade.length) return;
  const total = cascade.reduce((n, c) => n + c.count, 0);
  audit({
    actor,
    action: 'catalog_cascade',
    field: `catalog:${catalog.slug}`,
    oldValue: JSON.stringify(cascade),
    newValue: cascade[0].to,
    note: `Číselník „${catalog.name}“: nový zápis možnosti „${cascade[0].from}“ → „${cascade[0].to}“ přepsán u ${total} hodnot v registracích.`,
  });
}

/**
 * Přejmenuje sloupec nebo změní možnosti výběru (typ se měnit nedá).
 * Možnosti sloupce napojeného na lektorský portál mění jen schéma portálu (`fromPortalSchema`).
 */
export function updateColumn(catalogId, columnId, input, actor, { fromPortalSchema = false, formId } = {}) {
  return tx(() => {
    const catalog = requireCatalog(catalogId, { formId });
    const column = requireColumn(catalog.id, columnId);
    const label = input?.label !== undefined ? cleanName(input.label, 'sloupce') : column.label;
    if (column.locked && label !== column.label) throw new CatalogError('Systémový sloupec nelze přejmenovat.', 409);
    if (listColumns(catalog.id).some((c) => c.id !== column.id && c.label.toLowerCase() === label.toLowerCase())) {
      throw new CatalogError(`Sloupec „${label}“ už v tabulce je.`, 409);
    }
    let options = column.options;
    let respelledRows = [];
    const fields = formFieldsBoundTo(catalog, column.key);
    if (input?.options !== undefined && column.type === 'select') {
      options = cleanOptions(input.options);
      if (!options.length) throw new CatalogError('Výběr potřebuje alespoň jednu možnost.');
      const changed = options.length !== column.options.length || options.some((o, i) => o !== column.options[i]);
      const portalFields = changed && !fromPortalSchema ? portalFieldsBoundTo(catalog.formId, catalog.slug, column.key) : [];
      if (portalFields.length) {
        throw new CatalogError(`Možnosti sloupce používá lektorský portál (${portalFieldNames(portalFields)}). Upravte je ve Form Studiu.`, 409);
      }
      // Hodnoty systémových sloupců kromě triček (určení pokoje, jazyk lektora) kód porovnává
      // s pevným textem, proto u nich používaná možnost nesmí změnit ani zápis.
      const canRespell = !column.locked || catalog.slug === 'tshirts';
      const stale = listRows(catalog.id).filter((r) => r.data[column.key] && !options.includes(r.data[column.key]))
        .map((row) => ({ row, to: canRespell ? options.find((o) => fold(o) === fold(row.data[column.key])) : undefined }));
      const used = stale.filter((s) => s.to === undefined);
      if (used.length) throw new CatalogError(`Odebíranou možnost používá ${used.length} záznamů. Nejdřív je změňte.`, 409);
      respelledRows = stale;
    }
    db.prepare('UPDATE catalog_columns SET label = ?, options = ? WHERE id = ?').run(label, JSON.stringify(options), column.id);
    db.prepare('UPDATE catalogs SET updated_at = ? WHERE id = ?').run(nowLocal(), catalog.id);
    auditCatalogChange({ actor, catalog, note: `upraven sloupec „${label}“`, before: { label: column.label, options: column.options, ...(respelledRows.length && { values: respelledRows.map(({ row }) => ({ rowId: row.id, value: row.data[column.key] })) }) }, after: { label, options } });
    if (respelledRows.length) respellOptionValues({ catalog, column, rows: respelledRows, fields, actor });
    return getCatalogDetail(catalog.id);
  });
}

/** Odebere vlastní sloupec; hodnoty z řádků se uloží do auditu. */
export function deleteColumn(catalogId, columnId, actor, { formId } = {}) {
  return tx(() => {
    const catalog = requireCatalog(catalogId, { formId });
    const column = requireColumn(catalog.id, columnId);
    if (column.locked) throw new CatalogError('Systémový sloupec nelze odebrat.', 409);
    const linkedFields = formFieldsBoundTo(catalog, column.key);
    if (linkedFields.length) {
      throw new CatalogError(`Na sloupec je napojená otázka formuláře (${linkedFields.map((f) => `„${f.label}“`).join(', ')}). Nejdřív u ní změňte zdroj možností.`, 409);
    }
    const portalFields = portalFieldsBoundTo(catalog.formId, catalog.slug, column.key);
    if (portalFields.length) {
      throw new CatalogError(`Sloupec používá lektorský portál (${portalFieldNames(portalFields)}). Nejdřív ho z portálu odeberte ve Form Studiu.`, 409);
    }
    const rows = listRows(catalog.id);
    const values = rows.filter((r) => r.data[column.key] !== undefined).map((r) => ({ rowId: r.id, value: r.data[column.key] }));
    const update = db.prepare('UPDATE catalog_rows SET data = ? WHERE id = ?');
    for (const r of rows) {
      if (!(column.key in r.data)) continue;
      const { [column.key]: _removed, ...rest } = r.data;
      update.run(JSON.stringify(rest), r.id);
    }
    db.prepare('DELETE FROM catalog_columns WHERE id = ?').run(column.id);
    db.prepare('UPDATE catalogs SET updated_at = ? WHERE id = ?').run(nowLocal(), catalog.id);
    auditCatalogChange({ actor, catalog, note: `odebrán sloupec „${column.label}“`, before: { column, values } });
    return getCatalogDetail(catalog.id);
  });
}
