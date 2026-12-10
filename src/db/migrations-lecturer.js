// =============================================================================
//  Layer 1 Data: migrace 015_lecturer_portal – tabulky lektorských účtů,
//  příloh číselníků a idempotentní doplnění systémových sloupců (issue #141).
// =============================================================================

import { LECTURER_PORTAL_COLUMNS } from '../domain/catalog-seed.js';
import { LECTURER_PORTAL_SCHEMA_KV_KEY, buildDefaultLecturerPortalSchema } from '../domain/lecturer-portal-schema.js';

/**
 * Migrace 016: uloží výchozí schéma lektorského portálu do `kv` (issue #171).
 * Už uložené (upravené) schéma nepřepíše, opakované volání je no-op.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function seedLecturerPortalSchema(db) {
  db.prepare('INSERT OR IGNORE INTO kv (key, value) VALUES (?, ?)')
    .run(LECTURER_PORTAL_SCHEMA_KV_KEY, JSON.stringify(buildDefaultLecturerPortalSchema()));
}

/**
 * Migrace 023: smaže vysvětlující nápovědy (`help`) ve všech uložených schématech
 * portálu (globální klíč i `lecturer_portal_schema:<formId>`), ticket #26.
 * Ostatní části schématu nechá; nečitelný JSON přeskočí.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function stripLecturerPortalHelp(db) {
  const rows = db.prepare('SELECT key, value FROM kv WHERE key = ? OR key LIKE ?')
    .all(LECTURER_PORTAL_SCHEMA_KV_KEY, `${LECTURER_PORTAL_SCHEMA_KV_KEY}:%`);
  const update = db.prepare('UPDATE kv SET value = ? WHERE key = ?');
  for (const row of rows) {
    let schema;
    try { schema = JSON.parse(row.value); } catch { continue; }
    if (!Array.isArray(schema?.fields)) continue;
    for (const field of schema.fields) if (field && typeof field === 'object') field.help = { cs: '', en: '' };
    update.run(JSON.stringify(schema), row.key);
  }
}

/**
 * Vytvoří tabulky `lecturer_accounts` a `catalog_attachments` a doplní
 * systémové sloupce do existujících číselníků `lecturers` a `workshops`.
 * Běží uvnitř tx() z runMigrations(); opakované volání je 100% idempotentní.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateLecturerPortal(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lecturer_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lecturer_row_id INTEGER NOT NULL UNIQUE REFERENCES catalog_rows(id) ON DELETE CASCADE,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      token_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_lecturer_accounts_token_hash ON lecturer_accounts(token_hash);

    CREATE TABLE IF NOT EXISTS catalog_attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_slug TEXT NOT NULL DEFAULT '',
      owner_row_id INTEGER,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      data_base64 TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_catalog_attachments_owner ON catalog_attachments(owner_slug, owner_row_id);
  `);

  const findCatalogStmt = db.prepare('SELECT id FROM catalogs WHERE slug = ?');
  const listColKeysStmt = db.prepare('SELECT key FROM catalog_columns WHERE catalog_id = ?');
  const maxOrderStmt = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM catalog_columns WHERE catalog_id = ?');
  const insertColStmt = db.prepare(`
    INSERT OR IGNORE INTO catalog_columns
      (catalog_id, key, label, type, options, link_catalog_id, link_multi, is_locked, is_required, sort_order)
    VALUES (?, ?, ?, ?, ?, NULL, 0, ?, ?, ?)
  `);

  for (const slug of ['lecturers', 'workshops']) {
    const catalog = findCatalogStmt.get(slug);
    if (!catalog) continue;

    const existingKeys = new Set(listColKeysStmt.all(catalog.id).map((r) => r.key));
    let sortOrder = maxOrderStmt.get(catalog.id).m;

    for (const col of LECTURER_PORTAL_COLUMNS[slug] || []) {
      if (existingKeys.has(col.key)) continue;
      sortOrder += 10;
      insertColStmt.run(
        catalog.id,
        col.key,
        col.label,
        col.type,
        JSON.stringify(col.options || []),
        col.locked === false ? 0 : 1,
        col.required ? 1 : 0,
        sortOrder,
      );
      existingKeys.add(col.key);
    }
  }
}
