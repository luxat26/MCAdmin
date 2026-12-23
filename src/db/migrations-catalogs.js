// =============================================================================
//  Layer 1 Data: migrace 011_catalogs – tabulky relačních číselníků (epic #102)
//  a idempotentní naplnění systémových číselníků z src/fields.js.
// =============================================================================

import { buildSystemCatalogSeed, PRICING_CATALOG, DIET_SURCHARGE_COLUMN, SHARED_ROOM_COLUMN } from '../domain/catalog-seed.js';
import { buildDefaultLecturerPortalSchema } from '../domain/lecturer-portal-schema.js';
import { nowLocal } from '../validate.js';

/**
 * Vytvoří tabulky číselníků, přidá právo users.can_catalogs a naplní systémové číselníky.
 * Běží uvnitř tx() z runMigrations(); opakované volání nic nezdvojí.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateCatalogs(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS catalogs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      group_name TEXT NOT NULL DEFAULT '',
      is_system INTEGER NOT NULL DEFAULT 0,
      unique_keys TEXT NOT NULL DEFAULT '[]',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS catalog_columns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      catalog_id INTEGER NOT NULL REFERENCES catalogs(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      label TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'text',
      options TEXT NOT NULL DEFAULT '[]',
      link_catalog_id INTEGER REFERENCES catalogs(id),
      link_multi INTEGER NOT NULL DEFAULT 0,
      is_locked INTEGER NOT NULL DEFAULT 0,
      is_required INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      UNIQUE (catalog_id, key)
    );
    CREATE TABLE IF NOT EXISTS catalog_rows (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      catalog_id INTEGER NOT NULL REFERENCES catalogs(id) ON DELETE CASCADE,
      data TEXT NOT NULL DEFAULT '{}',
      sort_order INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_catalog_columns_catalog ON catalog_columns(catalog_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_catalog_rows_catalog ON catalog_rows(catalog_id, sort_order);
  `);

  const userCols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  if (!userCols.has('can_catalogs')) {
    db.exec('ALTER TABLE users ADD COLUMN can_catalogs INTEGER NOT NULL DEFAULT 0');
  }

  seedSystemCatalogs(db);
}

/**
 * Migrace 012: staré názvy položek (aliasy) pro přejmenování a migraci hodnot (PR4).
 * Tvar: JSON `{ [columnKey]: string[] }`.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateCatalogAliases(db) {
  const rowCols = new Set(db.prepare('PRAGMA table_info(catalog_rows)').all().map((c) => c.name));
  if (!rowCols.has('aliases')) db.exec("ALTER TABLE catalog_rows ADD COLUMN aliases TEXT NOT NULL DEFAULT '{}'");
}

/**
 * Naplní systémové číselníky jen do prázdné DB (všechny najednou).
 * Když už některý systémový číselník existuje, nic nevloží: odkazy (`ref`)
 * se dají převést na ID jen mezi řádky vloženými v jednom běhu.
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {string[]} Slugy nově vložených číselníků
 */
export function seedSystemCatalogs(db) {
  const now = nowLocal();
  const existing = new Map(db.prepare('SELECT id, slug FROM catalogs').all().map((r) => [r.slug, r.id]));
  const seed = buildSystemCatalogSeed();
  if (seed.some((cat) => existing.has(cat.slug))) return [];
  const insCatalog = db.prepare(`
    INSERT INTO catalogs (slug, name, group_name, is_system, unique_keys, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, ?, ?, ?)
  `);
  const insColumn = db.prepare(`
    INSERT INTO catalog_columns (catalog_id, key, label, type, options, link_catalog_id, link_multi, is_locked, is_required, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insRow = db.prepare('INSERT INTO catalog_rows (catalog_id, data, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)');

  const refToId = new Map();
  const inserted = [];
  seed.forEach((cat, catIndex) => {
    const catalogId = Number(insCatalog.run(cat.slug, cat.name, cat.group, JSON.stringify(cat.uniqueKeys || []), (catIndex + 1) * 10, now, now).lastInsertRowid);
    existing.set(cat.slug, catalogId);
    inserted.push(cat.slug);

    cat.columns.forEach((c, i) => {
      const linkId = c.type === 'link' ? existing.get(c.link) ?? null : null;
      insColumn.run(catalogId, c.key, c.label, c.type, JSON.stringify(c.options || []), linkId, c.multi ? 1 : 0, c.locked ? 1 : 0, c.required ? 1 : 0, (i + 1) * 10);
    });

    const linkCols = cat.columns.filter((c) => c.type === 'link');
    cat.rows.forEach((row, i) => {
      const data = { ...row.data };
      for (const c of linkCols) {
        if (c.multi) data[c.key] = (data[c.key] || []).map((ref) => refToId.get(ref)).filter(Boolean);
        else data[c.key] = data[c.key] ? refToId.get(data[c.key]) ?? null : null;
      }
      const rowId = Number(insRow.run(catalogId, JSON.stringify(data), (i + 1) * 10, now, now).lastInsertRowid);
      refToId.set(row.ref, rowId);
    });
  });
  return inserted;
}

/**
 * Založí pro daný formulář čistou systémovou strukturu číselníků (10 tabulek + sloupce,
 * kostru 9 bloků BLOK1–BLOK9 v `blocks` a položek Ceníku, ostatní tabulky s 0 řádky) a uzavřené
 * výchozí schéma lektorského portálu v `kv`. Běží nad předanou instancí `db`.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {number} targetFormId
 */
export function seedFormCatalogStructureOnDb(db, targetFormId) {
  const numFormId = Number(targetFormId);
  if (!Number.isInteger(numFormId) || numFormId <= 0) {
    throw new Error('seedFormCatalogStructure vyžaduje platné formId.');
  }

  const now = nowLocal();
  const seed = buildSystemCatalogSeed();
  const slugToId = new Map();

  const insCatalog = db.prepare(`
    INSERT INTO catalogs (form_id, slug, name, group_name, is_system, unique_keys, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
  `);
  const insColumn = db.prepare(`
    INSERT INTO catalog_columns (catalog_id, key, label, type, options, link_catalog_id, link_multi, is_locked, is_required, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insRow = db.prepare(`
    INSERT INTO catalog_rows (catalog_id, data, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `);

  seed.forEach((cat, catIndex) => {
    const catalogId = Number(insCatalog.run(
      numFormId,
      cat.slug,
      cat.name,
      cat.group,
      JSON.stringify(cat.uniqueKeys || []),
      (catIndex + 1) * 10,
      now,
      now,
    ).lastInsertRowid);
    slugToId.set(cat.slug, catalogId);

    cat.columns.forEach((c, i) => {
      const linkId = c.type === 'link' ? (slugToId.get(c.link) ?? null) : null;
      insColumn.run(
        catalogId,
        c.key,
        c.label,
        c.type,
        JSON.stringify(c.options || []),
        linkId,
        c.multi ? 1 : 0,
        c.locked ? 1 : 0,
        c.required ? 1 : 0,
        (i + 1) * 10,
      );
    });

    if (cat.slug === 'blocks' || cat.slug === 'pricing') {
      cat.rows.forEach((row, i) => {
        const data = cat.slug === 'blocks' ? { ...row.data, time: '' } : { ...row.data };
        insRow.run(catalogId, JSON.stringify(data), (i + 1) * 10, now, now);
      });
    }
  });

  const closedSchema = { ...buildDefaultLecturerPortalSchema(), isOpen: false };
  db.prepare('INSERT OR IGNORE INTO kv (key, value) VALUES (?, ?)')
    .run(`lecturer_portal_schema:${numFormId}`, JSON.stringify(closedSchema));
}

/**
 * Migrace 019: naváže číselníky, účty lektorů a schéma portálu na `forms(id)` (ADR-010).
 * Přestavuje tabulky `catalogs` a `lecturer_accounts` bez `RENAME _old`, vyžaduje `txForeignKeysOff`.
 * Plně idempotentní: pokud `catalogs` už má `form_id`, jen zajistí `current_edition_form_id`.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateCatalogsPerForm(db) {
  const defaultFormId = Number(db.prepare('SELECT MIN(id) AS id FROM forms').get()?.id) || 1;
  const catalogCols = new Set(db.prepare('PRAGMA table_info(catalogs)').all().map((c) => c.name));
  if (catalogCols.has('form_id')) {
    db.prepare('INSERT OR IGNORE INTO kv (key, value) VALUES (?, ?)').run('current_edition_form_id', String(defaultFormId));
    return;
  }

  db.exec(`
    CREATE TABLE catalogs_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      form_id INTEGER NOT NULL DEFAULT 1 REFERENCES forms(id),
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      group_name TEXT NOT NULL DEFAULT '',
      is_system INTEGER NOT NULL DEFAULT 0,
      unique_keys TEXT NOT NULL DEFAULT '[]',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (form_id, slug)
    );
  `);
  db.prepare(`
    INSERT INTO catalogs_new (id, form_id, slug, name, group_name, is_system, unique_keys, sort_order, created_at, updated_at)
    SELECT id, ?, slug, name, group_name, is_system, unique_keys, sort_order, created_at, updated_at FROM catalogs
  `).run(defaultFormId);
  db.exec(`
    DROP TABLE catalogs;
    ALTER TABLE catalogs_new RENAME TO catalogs;
    CREATE INDEX IF NOT EXISTS idx_catalogs_form_sort ON catalogs(form_id, sort_order, id);
  `);

  db.exec(`
    CREATE TABLE lecturer_accounts_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      form_id INTEGER NOT NULL DEFAULT 1 REFERENCES forms(id),
      lecturer_row_id INTEGER NOT NULL UNIQUE REFERENCES catalog_rows(id) ON DELETE CASCADE,
      email TEXT NOT NULL COLLATE NOCASE,
      token_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (form_id, email COLLATE NOCASE)
    );
  `);
  db.prepare(`
    INSERT INTO lecturer_accounts_new (id, form_id, lecturer_row_id, email, token_hash, created_at, updated_at)
    SELECT
      la.id,
      COALESCE(
        (SELECT c.form_id FROM catalog_rows r JOIN catalogs c ON c.id = r.catalog_id WHERE r.id = la.lecturer_row_id),
        ?
      ),
      la.lecturer_row_id,
      la.email,
      la.token_hash,
      la.created_at,
      la.updated_at
    FROM lecturer_accounts la
  `).run(defaultFormId);
  db.exec(`
    DROP TABLE lecturer_accounts;
    ALTER TABLE lecturer_accounts_new RENAME TO lecturer_accounts;
    CREATE INDEX IF NOT EXISTS idx_lecturer_accounts_token_hash ON lecturer_accounts(token_hash);
  `);

  const legacyKey = 'lecturer_portal_schema';
  const targetKey = `${legacyKey}:${defaultFormId}`;
  const legacySchema = db.prepare('SELECT value FROM kv WHERE key = ?').get(legacyKey);
  if (legacySchema) {
    const hasTarget = db.prepare('SELECT 1 FROM kv WHERE key = ?').get(targetKey);
    if (!hasTarget) {
      db.prepare('INSERT INTO kv (key, value) VALUES (?, ?)').run(targetKey, legacySchema.value);
    }
    db.prepare('DELETE FROM kv WHERE key = ?').run(legacyKey);
  }
  db.prepare('INSERT OR IGNORE INTO kv (key, value) VALUES (?, ?)').run('current_edition_form_id', String(defaultFormId));

  const extraForms = db.prepare(`
    SELECT f.id FROM forms f
    WHERE f.id != ?
      AND NOT EXISTS (SELECT 1 FROM catalogs c WHERE c.form_id = f.id)
  `).all(defaultFormId);
  for (const f of extraForms) {
    seedFormCatalogStructureOnDb(db, f.id);
  }
}

/**
 * Migrace 024 (#243): doplní všem ročníkům číselník „Ceník“ s kostrou položek
 * a do Stravy sloupec „Příplatek speciální strava“. Opakované volání je no-op.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migratePricingCatalog(db) {
  const now = nowLocal();
  const hasCatalog = db.prepare('SELECT id FROM catalogs WHERE form_id = ? AND slug = ?');
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM catalogs WHERE form_id = ?');
  const insCatalog = db.prepare(`
    INSERT INTO catalogs (form_id, slug, name, group_name, is_system, unique_keys, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
  `);
  const insColumn = db.prepare(`
    INSERT OR IGNORE INTO catalog_columns (catalog_id, key, label, type, options, link_catalog_id, link_multi, is_locked, is_required, sort_order)
    VALUES (?, ?, ?, ?, ?, NULL, 0, ?, ?, ?)
  `);
  const insRow = db.prepare('INSERT INTO catalog_rows (catalog_id, data, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)');
  const insertColumn = (catalogId, c, sortOrder) => insColumn.run(
    catalogId, c.key, c.label, c.type, JSON.stringify(c.options || []), c.locked ? 1 : 0, c.required ? 1 : 0, sortOrder,
  );

  for (const { id: formId } of db.prepare('SELECT id FROM forms ORDER BY id').all()) {
    if (hasCatalog.get(formId, PRICING_CATALOG.slug)) continue;
    const catalogId = Number(insCatalog.run(
      formId, PRICING_CATALOG.slug, PRICING_CATALOG.name, PRICING_CATALOG.group,
      JSON.stringify(PRICING_CATALOG.uniqueKeys), maxOrder.get(formId).m + 10, now, now,
    ).lastInsertRowid);
    PRICING_CATALOG.columns.forEach((c, i) => insertColumn(catalogId, c, (i + 1) * 10));
    PRICING_CATALOG.rows.forEach((row, i) => insRow.run(catalogId, JSON.stringify(row.data), (i + 1) * 10, now, now));
  }

  const colMax = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM catalog_columns WHERE catalog_id = ?');
  for (const { id } of db.prepare("SELECT id FROM catalogs WHERE slug = 'diets'").all()) {
    insertColumn(id, DIET_SURCHARGE_COLUMN, colMax.get(id).m + 10);
  }
}

/** Výchozí sloupce, které seed dřív zakládal jako vlastní (#327): `[slug tabulky, klíč sloupce]`. */
const FORMERLY_UNLOCKED_COLUMNS = [
  ['workshops', 'note'], ['lecturers', 'note'], ['pricing', 'name'],
  ['houses', 'short_name'], ['houses', 'subtitle'],
  ['rooms_accommodation', 'badge'], ['rooms_accommodation', 'badge_color'],
  ['diets', 'kitchen_note'],
];

/**
 * Migrace 031 (#327): zamkne výchozí sloupce systémových tabulek ve všech ročnících.
 * Název sloupce zůstane, opakované volání je no-op.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateLockDefaultCatalogColumns(db) {
  const lock = db.prepare(`
    UPDATE catalog_columns SET is_locked = 1
    WHERE key = ? AND catalog_id IN (SELECT id FROM catalogs WHERE slug = ? AND is_system = 1)
  `);
  for (const [slug, key] of FORMERLY_UNLOCKED_COLUMNS) lock.run(key, slug);
}

/**
 * Migrace 033 (#477): do Pokojů všech ročníků doplní sloupec „Bez výběru lůžka“ (vypnutý, řádky se nemění).
 * Má-li ročník vlastní sloupec téhož názvu, zůstane beze změny a nový se odliší dovětkem. Opakované volání je no-op.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateSharedRoomColumn(db) {
  const { key, label, type } = SHARED_ROOM_COLUMN;
  const columnsOf = db.prepare('SELECT label, sort_order FROM catalog_columns WHERE catalog_id = ?');
  const insert = db.prepare(`
    INSERT OR IGNORE INTO catalog_columns (catalog_id, key, label, type, options, link_catalog_id, link_multi, is_locked, is_required, sort_order)
    VALUES (?, ?, ?, ?, '[]', NULL, 0, 1, 0, ?)
  `);
  for (const { id } of db.prepare("SELECT id FROM catalogs WHERE slug = 'rooms_accommodation' AND is_system = 1").all()) {
    const columns = columnsOf.all(id);
    const isLabelTaken = columns.some((c) => c.label.toLowerCase() === label.toLowerCase());
    insert.run(id, key, isLabelTaken ? `${label} (společná místnost)` : label, type, Math.max(0, ...columns.map((c) => c.sort_order)) + 10);
  }
}
