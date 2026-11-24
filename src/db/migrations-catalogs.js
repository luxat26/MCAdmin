// =============================================================================
//  Layer 1 Data: migrace 011_catalogs – tabulky relačních číselníků (epic #102)
//  a idempotentní naplnění systémových číselníků z src/fields.js.
// =============================================================================

import { buildSystemCatalogSeed } from '../domain/catalog-seed.js';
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
