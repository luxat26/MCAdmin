// =============================================================================
//  Layer 1 Data Repository: Zakládání a klonování struktury číselníků pro ročník
//  (čistá struktura bez dat + kostra 9 bloků BLOK1–BLOK9 + schéma portálu).
// =============================================================================

import { db, tx, audit, kvGet, kvSet } from '../../db.js';
import { BASE_FIELDS } from '../../fields.js';
import { nowLocal } from '../../validate.js';
import { PRICING_CATALOG, buildSystemCatalogSeed, parseBlockLabel } from '../../domain/catalog-seed.js';
import { CatalogError, checkSystemValue } from '../../domain/catalog-values.js';
import { buildDefaultLecturerPortalSchema, validateLecturerPortalSchema } from '../../domain/lecturer-portal-schema.js';
import { seedFormCatalogStructureOnDb } from '../migrations-catalogs.js';

function requirePositiveFormId(formId, label) {
  const num = Number(formId);
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error(`${label} vyžaduje platné formId.`);
  }
  return num;
}

function insertFallbackBlocks(targetBlocksCatalogId, now) {
  const insertRow = db.prepare(`
    INSERT INTO catalog_rows (catalog_id, data, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `);
  const blockFields = BASE_FIELDS.filter((f) => /^ws_block\d+$/.test(f.key));
  blockFields.forEach((f, i) => {
    const data = { ...parseBlockLabel(f.label), time: '' };
    insertRow.run(targetBlocksCatalogId, JSON.stringify(data), (i + 1) * 10, now, now);
  });
}

/** Zkontroluje řádek Ceníku zdrojového ročníku, aby se chybná částka nebo datum nepřenesly do nového. */
function checkedPricingData(rawData) {
  const data = JSON.parse(rawData || '{}');
  for (const col of PRICING_CATALOG.columns) {
    const checked = checkSystemValue(col, data[col.key]);
    if (!checked.ok) throw new CatalogError(`${PRICING_CATALOG.name} – „${data.name || data.code}“ ve zdrojovém ročníku: ${checked.error}`);
    if (col.key in data) data[col.key] = checked.value;
  }
  return JSON.stringify(data);
}

/**
 * Založí pro daný formulář čistou systémovou strukturu číselníků (9 tabulek + sloupce,
 * kostru 9 bloků BLOK1–BLOK9 v `blocks`, ostatní tabulky s 0 řádky) a uzavřené
 * výchozí schéma lektorského portálu v `kv`.
 * @param {number} targetFormId
 * @param {string} [actor='Systém']
 * @returns {{ formId: number, catalogsCount: number }}
 */
export function seedFormCatalogStructure(targetFormId, actor = 'Systém') {
  const numTarget = requirePositiveFormId(targetFormId, 'seedFormCatalogStructure');
  return tx(() => {
    seedFormCatalogStructureOnDb(db, numTarget);
    const catalogsCount = db.prepare('SELECT COUNT(*) AS n FROM catalogs WHERE form_id = ?').get(numTarget).n;
    audit({
      actor,
      action: 'catalog_change',
      field: `catalog:${numTarget}:structure`,
      note: `Založena čistá struktura číselníků pro ročník #${numTarget} (${catalogsCount} tabulek).`,
    });
    return { formId: numTarget, catalogsCount };
  });
}

/**
 * Klonuje všechny tabulky a sloupce číselníků (vč. přemapování link_catalog_id),
 * nearchivovanou kostru bloků (s vyčištěným `time: ''`, fallback na BASE_FIELDS)
 * a schéma lektorského portálu (vždy s `isOpen: false`) ze `sourceFormId` do `targetFormId`.
 * @param {{ sourceFormId: number, targetFormId: number, actor?: string }} [options={}]
 * @returns {{ sourceFormId: number, targetFormId: number, catalogsCount: number }}
 */
export function cloneCatalogStructure({ sourceFormId, targetFormId, actor = 'Systém' } = {}) {
  const numSource = requirePositiveFormId(sourceFormId, 'cloneCatalogStructure(sourceFormId)');
  const numTarget = requirePositiveFormId(targetFormId, 'cloneCatalogStructure(targetFormId)');
  if (numSource === numTarget) {
    throw new Error('Zdrojový a cílový formulář pro klonování nesmí být stejný.');
  }

  return tx(() => {
    if (!db.prepare('SELECT 1 FROM forms WHERE id = ?').get(numSource)) {
      throw new CatalogError('Zdrojový ročník pro převzetí číselníků neexistuje.', 404);
    }
    const now = nowLocal();
    const sourceCatalogs = db.prepare('SELECT * FROM catalogs WHERE form_id = ? ORDER BY sort_order, id').all(numSource);
    const idMap = new Map();

    const insertCatalogStmt = db.prepare(`
      INSERT INTO catalogs (form_id, slug, name, group_name, is_system, unique_keys, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertColumnStmt = db.prepare(`
      INSERT INTO catalog_columns (catalog_id, key, label, type, options, link_catalog_id, link_multi, is_locked, is_required, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertRowStmt = db.prepare(`
      INSERT INTO catalog_rows (catalog_id, data, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `);

    for (const src of sourceCatalogs) {
      const newCatalogId = Number(insertCatalogStmt.run(
        numTarget,
        src.slug,
        src.name,
        src.group_name,
        src.is_system,
        src.unique_keys,
        src.sort_order,
        now,
        now,
      ).lastInsertRowid);
      idMap.set(src.id, newCatalogId);
    }

    const listColsStmt = db.prepare('SELECT * FROM catalog_columns WHERE catalog_id = ? ORDER BY sort_order, id');
    for (const src of sourceCatalogs) {
      const targetCatalogId = idMap.get(src.id);
      for (const col of listColsStmt.all(src.id)) {
        const nextLinkId = col.link_catalog_id ? (idMap.get(col.link_catalog_id) ?? null) : null;
        insertColumnStmt.run(
          targetCatalogId,
          col.key,
          col.label,
          col.type,
          col.options,
          nextLinkId,
          col.link_multi,
          col.is_locked,
          col.is_required,
          col.sort_order,
        );
      }
    }

    const sourceBlocks = sourceCatalogs.find((c) => c.slug === 'blocks');
    let targetBlocksId = sourceBlocks ? idMap.get(sourceBlocks.id) : null;
    if (!targetBlocksId) {
      const blocksSeed = buildSystemCatalogSeed().find((c) => c.slug === 'blocks');
      targetBlocksId = Number(insertCatalogStmt.run(
        numTarget,
        blocksSeed.slug,
        blocksSeed.name,
        blocksSeed.group,
        1,
        JSON.stringify(blocksSeed.uniqueKeys || []),
        10,
        now,
        now,
      ).lastInsertRowid);
      blocksSeed.columns.forEach((c, i) => {
        insertColumnStmt.run(
          targetBlocksId,
          c.key,
          c.label,
          c.type,
          JSON.stringify(c.options || []),
          null,
          c.multi ? 1 : 0,
          c.locked ? 1 : 0,
          c.required ? 1 : 0,
          (i + 1) * 10,
        );
      });
    }

    const sourceBlockRows = sourceBlocks
      ? db.prepare("SELECT data, sort_order FROM catalog_rows WHERE catalog_id = ? AND archived_at = '' ORDER BY sort_order, id").all(sourceBlocks.id)
      : [];
    if (sourceBlockRows.length > 0) {
      for (const r of sourceBlockRows) {
        let data = {};
        try { data = JSON.parse(r.data || '{}'); } catch {}
        data.time = '';
        insertRowStmt.run(targetBlocksId, JSON.stringify(data), r.sort_order, now, now);
      }
    } else {
      insertFallbackBlocks(targetBlocksId, now);
    }

    // Ceník (#243) se přebírá celý jako výchozí podklad pro nový ročník.
    const sourcePricing = sourceCatalogs.find((c) => c.slug === 'pricing');
    if (sourcePricing) {
      const pricingRows = db.prepare("SELECT data, sort_order FROM catalog_rows WHERE catalog_id = ? AND archived_at = '' ORDER BY sort_order, id").all(sourcePricing.id);
      for (const r of pricingRows) insertRowStmt.run(idMap.get(sourcePricing.id), checkedPricingData(r.data), r.sort_order, now, now);
    }

    const rawSourceSchema = kvGet(`lecturer_portal_schema:${numSource}`, null);
    const validated = rawSourceSchema ? validateLecturerPortalSchema(rawSourceSchema) : null;
    const baseSchema = validated?.valid ? validated.data : buildDefaultLecturerPortalSchema();
    kvSet(`lecturer_portal_schema:${numTarget}`, { ...structuredClone(baseSchema), isOpen: false });

    const catalogsCount = db.prepare('SELECT COUNT(*) AS n FROM catalogs WHERE form_id = ?').get(numTarget).n;
    audit({
      actor,
      action: 'catalog_change',
      field: `catalog:${numTarget}:structure`,
      note: `Naklonována struktura číselníků z ročníku #${numSource} do #${numTarget} (${catalogsCount} tabulek).`,
    });
    return { sourceFormId: numSource, targetFormId: numTarget, catalogsCount };
  });
}
