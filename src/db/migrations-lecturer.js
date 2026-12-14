// =============================================================================
//  Layer 1 Data: migrace 015_lecturer_portal – tabulky lektorských účtů,
//  příloh číselníků a idempotentní doplnění systémových sloupců (issue #141).
// =============================================================================

import { LECTURER_PORTAL_COLUMNS } from '../domain/catalog-seed.js';
import { PRICE_LIST_ROWS } from '../domain/pricing.js';
import { nowLocal } from '../validate.js';
import { LECTURER_PORTAL_SCHEMA_KV_KEY, buildDefaultLecturerPortalSchema } from '../domain/lecturer-portal-schema.js';
import { DEFAULT_REMINDER_TEMPLATES } from '../domain/lecturer-reminder.js';
import { DEFAULT_LECTURER_AUTO_TEMPLATES } from '../domain/lecturer-email-templates.js';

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

// Nová pole lektora (#277): klíč, pole schématu, vedle kterého se zařadí, a strana.
const STAY_PLAN_FIELDS = [['stay_type', 'stay_duration', 'before'], ['accommodation_wanted', 'stay_duration', 'after'], ['meals', 'meals_wanted', 'after']];
const STAY_PLAN_COLUMNS = ['stay_type', 'accommodation_wanted', 'meals'];
const STAY_COL_RULES = {
  stay_type: { allowedTypes: ['select'], requiredOptions: ['Celý MC', 'Na otočku'] },
  accommodation_wanted: { allowedTypes: ['select'], requiredOptions: ['Ano', 'Ne'] },
  meals: { allowedTypes: ['text', 'textarea'], requiredOptions: null },
};

function parseJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Zajistí v každém číselníku `lecturers` správnou definici systémových sloupců
 * `stay_type`, `accommodation_wanted` a `meals` (chybějící doplní, poškozené opraví
 * při zachování vlastního `label` a `sort_order`) a v `kv` srovná typ `lecturer.accommodation_wanted`.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function ensureLecturerStayColumns(db) {
  const colMax = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM catalog_columns WHERE catalog_id = ?');
  const findCol = db.prepare('SELECT id, type, options, link_catalog_id, link_multi, is_locked FROM catalog_columns WHERE catalog_id = ? AND key = ?');
  const insColumn = db.prepare(`
    INSERT INTO catalog_columns (catalog_id, key, label, type, options, link_catalog_id, link_multi, is_locked, is_required, sort_order)
    VALUES (?, ?, ?, ?, ?, NULL, 0, 1, 0, ?)
  `);
  const fixColumn = db.prepare(`
    UPDATE catalog_columns
    SET type = ?, options = ?, link_catalog_id = NULL, link_multi = 0, is_locked = 1
    WHERE id = ?
  `);

  const columns = LECTURER_PORTAL_COLUMNS.lecturers.filter((c) => STAY_PLAN_COLUMNS.includes(c.key));
  for (const { id } of db.prepare("SELECT id FROM catalogs WHERE slug = 'lecturers'").all()) {
    for (const c of columns) {
      const existing = findCol.get(id, c.key);
      if (!existing) {
        insColumn.run(id, c.key, c.label, c.type, JSON.stringify(c.options || []), colMax.get(id).m + 10);
        continue;
      }
      const rule = STAY_COL_RULES[c.key];
      const typeOk = rule.allowedTypes.includes(existing.type);
      const lockedOk = Number(existing.is_locked) === 1;
      const linkOk = existing.link_catalog_id === null && Number(existing.link_multi) === 0;
      const parsedOpts = parseJsonArray(existing.options);
      const optionsOk = !rule.requiredOptions || (
        Array.isArray(parsedOpts) && rule.requiredOptions.every((req) => parsedOpts.includes(req))
      );
      if (!typeOk || !lockedOk || !linkOk || !optionsOk) {
        const nextType = typeOk ? existing.type : c.type;
        const nextOptions = JSON.stringify(c.options || []);
        fixColumn.run(nextType, nextOptions, existing.id);
      }
    }
  }

  const accDefault = buildDefaultLecturerPortalSchema().fields.find((f) => f.entity === 'lecturer' && f.key === 'accommodation_wanted');
  const kvRows = db.prepare('SELECT key, value FROM kv WHERE key = ? OR key LIKE ?')
    .all(LECTURER_PORTAL_SCHEMA_KV_KEY, `${LECTURER_PORTAL_SCHEMA_KV_KEY}:%`);
  const updateKv = db.prepare('UPDATE kv SET value = ? WHERE key = ?');
  for (const row of kvRows) {
    let schema;
    try { schema = JSON.parse(row.value); } catch { continue; }
    if (!Array.isArray(schema?.fields)) continue;
    let changed = false;
    for (const field of schema.fields) {
      if (field?.entity === 'lecturer' && field.key === 'accommodation_wanted' && field.type !== 'yes_no') {
        field.type = 'yes_no';
        field.options = structuredClone(accDefault.options);
        field.maxLength = null;
        field.maxWords = null;
        changed = true;
      }
    }
    if (changed) updateKv.run(JSON.stringify(schema), row.key);
  }
}

/**
 * Migrace 025 (#277): délka pobytu, ubytování a výběr jídel lektora.
 * Doplní sloupce do všech číselníků `lecturers`, řádek `lecturer_night` do všech ceníků
 * a nová pole do uložených schémat portálu (vedle doby pobytu / zájmu o stravu).
 * Opakované volání je no-op.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateLecturerStayPlan(db) {
  const now = nowLocal();
  ensureLecturerStayColumns(db);

  const night = PRICE_LIST_ROWS.find((r) => r.code === 'lecturer_night');
  const rowMax = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM catalog_rows WHERE catalog_id = ?');
  const hasRow = db.prepare("SELECT 1 FROM catalog_rows WHERE catalog_id = ? AND json_extract(data, '$.code') = ?");
  const insRow = db.prepare('INSERT INTO catalog_rows (catalog_id, data, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)');
  for (const { id } of db.prepare("SELECT id FROM catalogs WHERE slug = 'pricing'").all()) {
    if (hasRow.get(id, night.code)) continue;
    const data = { code: night.code, name: night.name, amount_czk: night.amount, valid_until: '', value: '' };
    insRow.run(id, JSON.stringify(data), rowMax.get(id).m + 10, now, now);
  }

  const defaults = buildDefaultLecturerPortalSchema().fields.filter((f) => f.entity === 'lecturer');
  const rows = db.prepare('SELECT key, value FROM kv WHERE key = ? OR key LIKE ?')
    .all(LECTURER_PORTAL_SCHEMA_KV_KEY, `${LECTURER_PORTAL_SCHEMA_KV_KEY}:%`);
  const update = db.prepare('UPDATE kv SET value = ? WHERE key = ?');
  for (const row of rows) {
    let schema;
    try { schema = JSON.parse(row.value); } catch { continue; }
    if (!Array.isArray(schema?.fields)) continue;
    const lecturerKeys = new Set(schema.fields.filter((f) => f?.entity === 'lecturer').map((f) => f.key));
    let changed = false;
    for (const [key, anchorKey, side] of STAY_PLAN_FIELDS) {
      if (lecturerKeys.has(key)) continue;
      const anchor = schema.fields.find((f) => f?.entity === 'lecturer' && f.key === anchorKey);
      const field = structuredClone(defaults.find((f) => f.key === key));
      // Pořadí se přečísluje po 10 při dalším čtení; nové pole se vejde těsně před / za kotvu.
      field.order = anchor ? Number(anchor.order) + (side === 'before' ? -5 : 5) : 5;
      if (anchor && anchor.visible === false) field.visible = false; // skrytou dobu pobytu / stravu organizátor nechce
      schema.fields.push(field);
      lecturerKeys.add(key);
      changed = true;
    }
    if (changed) update.run(JSON.stringify(schema), row.key);
  }
}

/**
 * Migrace 026 (#280): systémové šablony upomínky k registraci pro lektory „Celý MC“ (CZ/EN).
 * Existující šablonu se stejným klíčem nepřepíše, opakované volání je no-op.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function seedLecturerReminderTemplates(db) {
  insertSystemTemplates(db, DEFAULT_REMINDER_TEMPLATES);
}

/**
 * Migrace 027 (#297): systémové šablony automatických e-mailů lektorům (potvrzení, úprava,
 * nový odkaz; CZ/EN). Existující šablonu se stejným klíčem nepřepíše.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function seedLecturerAutoEmailTemplates(db) {
  insertSystemTemplates(db, DEFAULT_LECTURER_AUTO_TEMPLATES);
}

/**
 * Migrace 028 (#316): vytvoří tabulku `lecturer_lookup_tokens` pro odkazy bez rotace
 * primárního tokenu a srovná případně nekompatibilní sloupce pobytu/jídel u lektorů.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateLecturerTokensAndStayCols(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lecturer_lookup_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES lecturer_accounts(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_lecturer_lookup_tokens_account ON lecturer_lookup_tokens(account_id);
    CREATE INDEX IF NOT EXISTS idx_lecturer_lookup_tokens_hash ON lecturer_lookup_tokens(token_hash);
  `);
  ensureLecturerStayColumns(db);
}

const DEFAULT_EQUIPMENT_OPTIONS = [{ value: 'Projektor', label: { cs: 'Projektor', en: 'Projector' }, desc: { cs: '', en: '' } }];

/**
 * Migrace 029 (#325): doplní výchozí zaškrtávací volbu `Projektor` k poli `workshop.note`
 * v uložených schématech portálu, pokud mají `options` prázdné nebo chybějící.
 * Vyplněné možnosti a nečitelný JSON nechá beze změny; opakované volání je no-op.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateLecturerEquipmentOptions(db) {
  const rows = db.prepare('SELECT key, value FROM kv WHERE key = ? OR key LIKE ?')
    .all(LECTURER_PORTAL_SCHEMA_KV_KEY, `${LECTURER_PORTAL_SCHEMA_KV_KEY}:%`);
  const update = db.prepare('UPDATE kv SET value = ? WHERE key = ?');
  for (const row of rows) {
    let schema;
    try { schema = JSON.parse(row.value); } catch { continue; }
    if (!Array.isArray(schema?.fields)) continue;
    let changed = false;
    for (const field of schema.fields) {
      if (field?.entity === 'workshop' && field.key === 'note' && (!Array.isArray(field.options) || field.options.length === 0)) {
        field.options = structuredClone(DEFAULT_EQUIPMENT_OPTIONS);
        changed = true;
      }
    }
    if (changed) update.run(JSON.stringify(schema), row.key);
  }
}

function insertSystemTemplates(db, templates) {
  const now = nowLocal();
  const ins = db.prepare(`
    INSERT OR IGNORE INTO email_templates (key, name, subject, body, is_system, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?)
  `);
  for (const t of templates) ins.run(t.key, t.name, t.subject, t.body, now, now);
}
