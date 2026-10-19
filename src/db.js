import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config, updateEnvFile } from './config.js';
import { FIELDS, COLUMN_KEYS, syncCustomFields } from './fields.js';
import { nowLocal } from './validate.js';

fs.mkdirSync(config.dataDir, { recursive: true });
export const DB_FILE = path.join(config.dataDir, 'app.db');

export const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

// ---------------------------------------------------------------- schéma ----
db.exec(`
CREATE TABLE IF NOT EXISTS registrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  gdpr_consent TEXT NOT NULL DEFAULT 'Ano'
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  picture TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'admin',          -- admin | superadmin
  status TEXT NOT NULL DEFAULT 'pending',      -- pending | active | disabled
  columns TEXT NOT NULL DEFAULT '[]',          -- JSON pole klíčů sloupců
  can_export INTEGER NOT NULL DEFAULT 0,
  can_edit INTEGER NOT NULL DEFAULT 0,
  can_delete INTEGER NOT NULL DEFAULT 0,
  can_stats INTEGER NOT NULL DEFAULT 0,
  can_email INTEGER NOT NULL DEFAULT 0,
  is_test INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS saved_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  config TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  registration_id INTEGER,
  field TEXT,
  old_value TEXT,
  new_value TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_reg ON audit_log(registration_id);
CREATE TABLE IF NOT EXISTS forms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  sheet_tab TEXT NOT NULL DEFAULT 'Registrace',
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_snapshot (
  registration_id INTEGER PRIMARY KEY,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS deleted_registrations (
  id INTEGER PRIMARY KEY,
  deleted_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL,
  sheet_row INTEGER,
  registration_id INTEGER,
  field TEXT,
  value TEXT,
  reason TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS email_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  is_system INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS custom_fields (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'text',
  required INTEGER NOT NULL DEFAULT 0,
  group_name TEXT NOT NULL DEFAULT 'other',
  options TEXT NOT NULL DEFAULT '[]',
  placeholder TEXT NOT NULL DEFAULT '',
  form_label TEXT NOT NULL DEFAULT '',
  sensitive INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
`);

export function reloadCustomFields() {
  const customRows = db.prepare('SELECT * FROM custom_fields ORDER BY id ASC').all();
  syncCustomFields(customRows);
  const regCols = new Set(db.prepare('PRAGMA table_info(registrations)').all().map((r) => r.name));
  for (const f of FIELDS) {
    if (!/^[a-z_][a-z0-9_]*$/.test(f.key)) throw new Error(`Neplatný klíč pole: ${f.key}`);
    if (!regCols.has(f.key)) {
      db.exec(`ALTER TABLE registrations ADD COLUMN "${f.key}" TEXT NOT NULL DEFAULT ''`);
    }
  }
}

// Automatická migrace sloupců v tabulkách
{
  // Načtení vlastních polí a migrace sloupců v registrations
  reloadCustomFields();

  const regCols = new Set(db.prepare('PRAGMA table_info(registrations)').all().map((r) => r.name));
  if (!regCols.has('form_id')) {
    try { db.exec('ALTER TABLE registrations ADD COLUMN form_id INTEGER NOT NULL DEFAULT 1'); } catch {}
  }
  if (!regCols.has('seq_id')) {
    try { db.exec('ALTER TABLE registrations ADD COLUMN seq_id INTEGER NOT NULL DEFAULT 0'); } catch {}
  }

  // Dopočítání seq_id (pořadové číslo v rámci konkrétního formuláře od 1)
  {
    // Pro hlavní formulář (form_id = 1) zachováme seq_id = id, pokud ještě nebylo nastaveno
    db.exec('UPDATE registrations SET seq_id = id WHERE form_id = 1 AND (seq_id IS NULL OR seq_id <= 0)');
    // Pro ostatní formuláře (form_id > 1) zajistíme souvislé číslování od 1
    const otherForms = db.prepare('SELECT DISTINCT form_id FROM registrations WHERE form_id > 1').all();
    for (const { form_id } of otherForms) {
      const rows = db.prepare('SELECT id, seq_id FROM registrations WHERE form_id = ? ORDER BY id ASC').all(form_id);
      const needsRenumber = rows.some((r, idx) => !r.seq_id || r.seq_id <= 0 || (idx === 0 && r.seq_id > 1 && r.seq_id === r.id));
      if (needsRenumber) {
        const up = db.prepare('UPDATE registrations SET seq_id = ? WHERE id = ?');
        rows.forEach((r, idx) => up.run(idx + 1, r.id));
      }
    }
  }

  // Migrace sloupců ve forms (layout_mode, fields_config)
  const formCols = new Set(db.prepare('PRAGMA table_info(forms)').all().map((r) => r.name));
  if (!formCols.has('layout_mode')) {
    try { db.exec("ALTER TABLE forms ADD COLUMN layout_mode TEXT NOT NULL DEFAULT 'single'"); } catch {}
  }
  if (!formCols.has('fields_config')) {
    try { db.exec("ALTER TABLE forms ADD COLUMN fields_config TEXT NOT NULL DEFAULT '{}'"); } catch {}
  }

  // Users oprávnění
  const userCols = new Set(db.prepare('PRAGMA table_info(users)').all().map((r) => r.name));
  if (!userCols.has('can_create')) try { db.exec('ALTER TABLE users ADD COLUMN can_create INTEGER NOT NULL DEFAULT 0'); } catch {}
  if (!userCols.has('can_sync')) try { db.exec('ALTER TABLE users ADD COLUMN can_sync INTEGER NOT NULL DEFAULT 0'); } catch {}
  if (!userCols.has('can_backups')) try { db.exec('ALTER TABLE users ADD COLUMN can_backups INTEGER NOT NULL DEFAULT 0'); } catch {}
  if (!userCols.has('can_audit')) try { db.exec('ALTER TABLE users ADD COLUMN can_audit INTEGER NOT NULL DEFAULT 0'); } catch {}
  if (!userCols.has('can_stats')) try { db.exec('ALTER TABLE users ADD COLUMN can_stats INTEGER NOT NULL DEFAULT 0'); } catch {}
  if (!userCols.has('can_email')) try { db.exec('ALTER TABLE users ADD COLUMN can_email INTEGER NOT NULL DEFAULT 0'); } catch {}

  // Audit log - podpora návratu v čase (reverted_at, reverted_by)
  const auditCols = new Set(db.prepare('PRAGMA table_info(audit_log)').all().map((r) => r.name));
  if (!auditCols.has('reverted_at')) try { db.exec('ALTER TABLE audit_log ADD COLUMN reverted_at TEXT'); } catch {}
  if (!auditCols.has('reverted_by')) try { db.exec('ALTER TABLE audit_log ADD COLUMN reverted_by TEXT'); } catch {}

  // Výchozí formulář
  const defForm = db.prepare('SELECT id FROM forms WHERE id = 1').get();
  if (!defForm) {
    db.prepare(`
      INSERT INTO forms (id, slug, title, description, sheet_tab, is_active, layout_mode, fields_config, created_at)
      VALUES (1, 'hlavni-2026', 'Hlavní registrace 2026', 'Oficiální registrace účastníků na akci MC-2026', 'Registrace', 1, 'single', '{}', ?)
    `).run(nowLocal());
  }

  // Výchozí šablony e-mailů
  const emailTplCount = db.prepare('SELECT count(*) as cnt FROM email_templates').get()?.cnt || 0;
  if (emailTplCount === 0) {
    const now = nowLocal();
    const insTpl = db.prepare(`
      INSERT INTO email_templates (key, name, subject, body, is_system, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, ?, ?)
    `);

    insTpl.run(
      'registration_confirm',
      'Potvrzení registrace + QR platba',
      'Potvrzení registrace na akci MC 2026 – {{first_name}} {{last_name}}',
      `Ahoj {{first_name}},\n\nděkujeme za registraci na akci MC 2026!\nTvá přihláška byla úspěšně přijata a zaevidována pod číslem #{{seq_id}}.\n\nRekapitulace registrace:\n- Jméno a příjmení: {{first_name}} {{last_name}}\n- E-mail: {{email}}\n- Město: {{city}}\n- Typ vstupenky: {{ticket_type}}\n\nPlatební instrukce:\n- Částka k úhradě: {{amount}} Kč\n- Číslo účtu: {{account_number}}\n- Variabilní symbol: {{variable_symbol}}\n- Zpráva pro příjemce: {{first_name}} {{last_name}} - MC2026\n\nPro rychlou platbu v mobilním bankovnictví načtěte přiložený bankovní QR kód:\n{{qr_code}}\n\nTěšíme se na tebe!\nTým organizátorů MC 2026`,
      now, now
    );

    insTpl.run(
      'payment_reminder',
      'Upomínka k platbě přihlášky',
      'Připomenutí platby registrace – {{first_name}} {{last_name}}',
      `Ahoj {{first_name}},\n\nrádi bychom ti připomněli dokončení úhrady registrace na akci MC 2026 (#{{seq_id}}).\n\nPlatební údaje:\n- Částka k úhradě: {{amount}} Kč\n- Číslo účtu: {{account_number}}\n- Variabilní symbol: {{variable_symbol}}\n\nBankovní QR kód pro okamžitou platbu:\n{{qr_code}}\n\nPokud jsi platbu již odeslal/a v posledních 24 hodinách, považuj prosím tuto zprávu za bezpředmětnou.\n\nS pozdravem,\nTým organizátorů MC 2026`,
      now, now
    );

    insTpl.run(
      'custom',
      'Obecná zpráva / Organizační info',
      'Důležité organizační informace k akci MC 2026',
      `Ahoj {{first_name}},\n\nzasíláme ti důležité organizační informace k nadcházející akci MC 2026.\n\n[Zde doplňte text zprávy pro účastníky...]\n\nV případě dotazů se na nás neváhej obrátit.\n\nTěšíme se na tebe!\nTým organizátorů MC 2026`,
      now, now
    );
  }
}

// ------------------------------------------------------------- helpery ----
let txDepth = 0;
export function tx(fn) {
  if (txDepth > 0) return fn();
  txDepth++;
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  } finally {
    txDepth--;
  }
}

export function audit({ actor, action, registrationId = null, field = null, oldValue = null, newValue = null, note = null }) {
  db.prepare(
    'INSERT INTO audit_log (ts, actor, action, registration_id, field, old_value, new_value, note) VALUES (?,?,?,?,?,?,?,?)'
  ).run(nowLocal(), actor, action, registrationId, field, oldValue, newValue, note);
}

// -------------------------------------------------------- vlastní pole ----
export function allCustomFields() {
  return db.prepare('SELECT * FROM custom_fields ORDER BY id ASC').all().map((r) => {
    let options = [];
    try { options = JSON.parse(r.options || '[]'); } catch {}
    return { ...r, required: !!r.required, sensitive: !!r.sensitive, options };
  });
}

export function createCustomField({ label, key, type = 'text', required = false, group = 'other', options = [], placeholder = '', formLabel = '', sensitive = false }) {
  const cleanLabel = String(label || '').trim().slice(0, 80);
  if (!cleanLabel) throw new Error('Zadejte název otázky/pole.');

  let baseKey = String(key || cleanLabel)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);

  if (!baseKey || !/^[a-z]/.test(baseKey)) baseKey = 'custom_' + (baseKey || 'pole');
  if (!baseKey.startsWith('custom_') && COLUMN_KEYS.includes(baseKey)) {
    baseKey = 'custom_' + baseKey;
  }
  let finalKey = baseKey;
  let suffix = 2;
  while (COLUMN_KEYS.includes(finalKey)) {
    finalKey = `${baseKey}_${suffix++}`;
  }

  const validTypes = ['text', 'textarea', 'select', 'bool', 'number', 'date', 'email', 'tel'];
  const finalType = validTypes.includes(type) ? type : 'text';
  const validGroups = ['personal', 'address', 'event', 'logistics', 'emergency', 'other'];
  const finalGroup = validGroups.includes(group) ? group : 'other';

  const optsArray = Array.isArray(options)
    ? options.map((o) => String(o).trim()).filter(Boolean)
    : String(options || '').split(',').map((o) => o.trim()).filter(Boolean);

  db.prepare(`
    INSERT INTO custom_fields (key, label, type, required, group_name, options, placeholder, form_label, sensitive, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    finalKey,
    cleanLabel,
    finalType,
    required ? 1 : 0,
    finalGroup,
    JSON.stringify(optsArray),
    String(placeholder || '').trim().slice(0, 120),
    String(formLabel || cleanLabel).trim().slice(0, 140),
    sensitive ? 1 : 0,
    nowLocal()
  );

  reloadCustomFields();

  // Automaticky přidáme nový sloupec i aktivním adminům, kteří mají povolené úpravy/tvorbu
  try {
    const users = db.prepare("SELECT id, columns FROM users WHERE role = 'admin' AND (can_create = 1 OR can_edit = 1)").all();
    for (const u of users) {
      let cols = [];
      try { cols = JSON.parse(u.columns || '[]'); } catch {}
      if (Array.isArray(cols) && !cols.includes(finalKey)) {
        cols.push(finalKey);
        db.prepare('UPDATE users SET columns = ? WHERE id = ?').run(JSON.stringify(cols), u.id);
      }
    }
  } catch {}

  return finalKey;
}

export function deleteCustomField(key) {
  const existing = db.prepare('SELECT * FROM custom_fields WHERE key = ?').get(key);
  if (!existing) throw new Error('Toto vlastní pole neexistuje (standardní pole nelze smazat, pouze vypnout ve formuláři).');
  db.prepare('DELETE FROM custom_fields WHERE key = ?').run(key);
  reloadCustomFields();
  return true;
}

// ------------------------------------------------------------- formuláře ----
function hydrateForm(f) {
  if (!f) return null;
  let fieldsConfig = {};
  try {
    fieldsConfig = typeof f.fields_config === 'string' ? JSON.parse(f.fields_config || '{}') : (f.fields_config || {});
  } catch {}
  const count = Number(f.registration_count ?? f.reg_count ?? 0);
  return {
    ...f,
    is_active: f.is_active ? 1 : 0,
    layout_mode: f.layout_mode || 'single',
    registration_count: count,
    reg_count: count,
    fieldsConfig,
  };
}

export function allForms() {
  const forms = db.prepare(`
    SELECT f.*, COUNT(r.id) AS registration_count
    FROM forms f
    LEFT JOIN registrations r ON r.form_id = f.id
    GROUP BY f.id
    ORDER BY f.id ASC
  `).all();
  return forms.map(hydrateForm);
}

export function getForm(id) {
  const row = db.prepare(`
    SELECT f.*, (SELECT COUNT(*) FROM registrations r WHERE r.form_id = f.id) AS registration_count
    FROM forms f
    WHERE f.id = ?
  `).get(id) ?? null;
  return hydrateForm(row);
}

export function getFormBySlug(slug) {
  const row = db.prepare(`
    SELECT f.*, (SELECT COUNT(*) FROM registrations r WHERE r.form_id = f.id) AS registration_count
    FROM forms f
    WHERE f.slug = ?
  `).get(slug) ?? null;
  return hydrateForm(row);
}

function makeSlug(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

export function createForm({ slug, title, description = '', sheetTab = '', layoutMode = 'single', fieldsConfig = {} }) {
  const baseSlug = makeSlug(slug || title) || `form-${Date.now()}`;
  let finalSlug = baseSlug;
  let slugSuffix = 2;
  while (db.prepare('SELECT 1 FROM forms WHERE slug = ?').get(finalSlug)) {
    finalSlug = `${baseSlug}-${slugSuffix++}`;
  }

  const baseTab = (sheetTab || title).trim().slice(0, 26) || `List ${Date.now()}`;
  let finalTab = baseTab;
  let tabSuffix = 2;
  while (db.prepare('SELECT 1 FROM forms WHERE sheet_tab = ?').get(finalTab)) {
    finalTab = `${baseTab} (${tabSuffix++})`;
  }

  const finalLayout = layoutMode === 'steps' ? 'steps' : 'single';
  const finalCfg = typeof fieldsConfig === 'string' ? fieldsConfig : JSON.stringify(fieldsConfig || {});
  const r = db.prepare(`
    INSERT INTO forms (slug, title, description, sheet_tab, is_active, layout_mode, fields_config, created_at)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?)
  `).run(finalSlug, title, description, finalTab, finalLayout, finalCfg, nowLocal());
  return Number(r.lastInsertRowid);
}

export function updateForm(id, { title, description, slug, sheetTab, isActive, layoutMode, fieldsConfig }) {
  const f = getForm(id);
  if (!f) return null;
  const nextLayout = layoutMode !== undefined ? (layoutMode === 'steps' ? 'steps' : 'single') : (f.layout_mode || 'single');
  const nextCfg = fieldsConfig !== undefined
    ? (typeof fieldsConfig === 'string' ? fieldsConfig : JSON.stringify(fieldsConfig || {}))
    : f.fields_config || '{}';

  let nextSlug = f.slug;
  if (slug !== undefined && String(slug).trim() !== '') {
    const clean = makeSlug(slug);
    if (clean && clean !== f.slug) {
      const taken = db.prepare('SELECT 1 FROM forms WHERE slug = ? AND id != ?').get(clean, id);
      if (taken) throw new Error('Tento URL identifikátor (slug) už používá jiný formulář.');
      nextSlug = clean;
    }
  }

  let nextTab = f.sheet_tab;
  if (sheetTab !== undefined && String(sheetTab).trim() !== '') {
    const cleanTab = String(sheetTab).trim().slice(0, 30);
    if (cleanTab !== f.sheet_tab) {
      const takenTab = db.prepare('SELECT 1 FROM forms WHERE sheet_tab = ? AND id != ?').get(cleanTab, id);
      if (takenTab) throw new Error('Tento název listu Google Sheets už používá jiná databáze.');
      nextTab = cleanTab;
    }
  }

  db.prepare(`
    UPDATE forms
    SET title = ?, description = ?, slug = ?, sheet_tab = ?, is_active = ?, layout_mode = ?, fields_config = ?
    WHERE id = ?
  `).run(
    title !== undefined && String(title).trim() !== '' ? String(title).trim() : f.title,
    description ?? f.description,
    nextSlug,
    nextTab,
    isActive !== undefined ? (isActive ? 1 : 0) : f.is_active,
    nextLayout,
    nextCfg,
    id
  );
  return getForm(id);
}

export function deleteForm(id) {
  const numId = Number(id);
  if (numId === 1) {
    throw new Error('Výchozí hlavní databázi (#1) nelze smazat — můžete ji ale přejmenovat.');
  }
  const f = getForm(numId);
  if (!f) throw new Error('Databáze/formulář neexistuje.');
  tx(() => {
    const regIds = db.prepare('SELECT id FROM registrations WHERE form_id = ?').all(numId).map((r) => r.id);
    const delSnap = db.prepare('DELETE FROM sync_snapshot WHERE registration_id = ?');
    for (const rid of regIds) {
      delSnap.run(rid);
    }
    db.prepare('DELETE FROM registrations WHERE form_id = ?').run(numId);
    db.prepare('DELETE FROM forms WHERE id = ?').run(numId);
  });
  return f;
}

export function getRegistration(id) {
  return db.prepare('SELECT * FROM registrations WHERE id = ?').get(id) ?? null;
}

export function getRegistrationBySeq(formId, seqId) {
  return db.prepare('SELECT * FROM registrations WHERE form_id = ? AND seq_id = ?').get(Number(formId), Number(seqId)) ?? null;
}

export function allRegistrations(formId = null) {
  if (formId && formId !== 'all') {
    return db.prepare('SELECT * FROM registrations WHERE form_id = ? ORDER BY seq_id ASC, id ASC').all(Number(formId));
  }
  return db.prepare('SELECT * FROM registrations ORDER BY id ASC').all();
}

export function insertRegistration(data, { createdAt = nowLocal(), gdpr = 'Ano', formId = 1, seqId = null } = {}) {
  const targetFormId = Number(formId) || 1;
  const nextSeq = seqId && Number(seqId) > 0
    ? Number(seqId)
    : (Number(db.prepare('SELECT COALESCE(MAX(seq_id), 0) AS m FROM registrations WHERE form_id = ?').get(targetFormId)?.m || 0) + 1);
  const keys = FIELDS.map((f) => f.key);
  const cols = ['created_at', 'updated_at', 'gdpr_consent', 'form_id', 'seq_id', ...keys].map((k) => `"${k}"`).join(',');
  const qs = new Array(keys.length + 5).fill('?').join(',');
  const r = db
    .prepare(`INSERT INTO registrations (${cols}) VALUES (${qs})`)
    .run(createdAt, createdAt, gdpr, targetFormId, nextSeq, ...keys.map((k) => data[k] ?? ''));
  return Number(r.lastInsertRowid);
}

export function updateRegistrationField(id, key, value) {
  if (!COLUMN_KEYS.includes(key)) throw new Error('Neznámý sloupec');
  db.prepare(`UPDATE registrations SET "${key}" = ?, updated_at = ? WHERE id = ?`).run(value, nowLocal(), id);
}

export function deleteRegistration(id) {
  return tx(() => {
    const rec = db.prepare('SELECT * FROM registrations WHERE id = ?').get(id);
    db.prepare('DELETE FROM registrations WHERE id = ?').run(id);
    db.prepare('DELETE FROM sync_snapshot WHERE registration_id = ?').run(id);
    db.prepare('INSERT OR REPLACE INTO deleted_registrations (id, deleted_at) VALUES (?, ?)').run(id, nowLocal());
    if (rec && rec.seq_id) {
      // Uložíme i informaci o smazaném seq_id v rámci formuláře pro Google Sheets sync
      const key = `deleted_seq_form_${rec.form_id || 1}`;
      const list = kvGet(key, []);
      if (!list.includes(rec.seq_id)) {
        list.push(rec.seq_id);
        kvSet(key, list);
      }
    }
    return rec;
  });
}

/**
 * Obnoví smazanou registraci v DB se všemi původními poli a ID.
 */
export function restoreRegistration(rec) {
  if (!rec || !rec.id) throw new Error('Neplatná data pro obnovení registrace.');
  return tx(() => {
    const allCols = new Set(db.prepare('PRAGMA table_info(registrations)').all().map((r) => r.name));
    const insertKeys = [];
    const insertVals = [];
    for (const [k, v] of Object.entries(rec)) {
      if (allCols.has(k)) {
        insertKeys.push(`"${k}"`);
        insertVals.push(v ?? '');
      }
    }
    const colsSql = insertKeys.join(', ');
    const qs = new Array(insertKeys.length).fill('?').join(', ');
    db.prepare(`INSERT OR REPLACE INTO registrations (${colsSql}) VALUES (${qs})`).run(...insertVals);

    // Odstraníme ze seznamu smazaných
    db.prepare('DELETE FROM deleted_registrations WHERE id = ?').run(rec.id);
    if (rec.seq_id) {
      const key = `deleted_seq_form_${rec.form_id || 1}`;
      const list = kvGet(key, []).filter((s) => Number(s) !== Number(rec.seq_id));
      kvSet(key, list);
    }
    return getRegistration(rec.id);
  });
}

/**
 * Vrátí jednu konkrétní akci v audit logu (obnoví smazaného, vrátí editované pole, smaže vytvořeného).
 */
export function revertAuditAction(auditId, actor) {
  const numId = Number(auditId);
  if (!numId) throw new Error('Neplatné ID auditního záznamu.');

  return tx(() => {
    const entry = db.prepare('SELECT * FROM audit_log WHERE id = ?').get(numId);
    if (!entry) throw new Error('Auditní záznam nebyl nalezen.');

    let result = null;
    const now = nowLocal();

    if (entry.action === 'delete') {
      if (!entry.old_value) throw new Error('Pro smazanou registraci chybí záloha dat v audit logu.');
      let rec;
      try {
        rec = JSON.parse(entry.old_value);
      } catch {
        throw new Error('Nepodařilo se přečíst zálohu smazaných dat.');
      }
      restoreRegistration(rec);
      result = { type: 'restore', id: rec.id, seqId: rec.seq_id || rec.id, name: `${rec.first_name} ${rec.last_name}` };
      audit({
        actor,
        action: 'revert',
        registrationId: rec.id,
        note: `Obnoven smazaný účastník #${rec.seq_id || rec.id} (${rec.first_name} ${rec.last_name}) z auditu #${numId}`,
      });
    } else if (entry.action === 'update' || entry.action === 'conflict') {
      if (!entry.field) throw new Error('Auditní záznam neobsahuje název pole.');
      const rec = getRegistration(entry.registration_id);
      if (!rec) throw new Error(`Registrace #${entry.registration_id} neexistuje (byla smazána). Nejprve obnovte její smazání.`);

      const curVal = String(rec[entry.field] ?? '');
      const restoreVal = entry.old_value ?? '';
      updateRegistrationField(rec.id, entry.field, restoreVal);
      result = { type: 'update', id: rec.id, field: entry.field, from: curVal, to: restoreVal };
      audit({
        actor,
        action: 'revert',
        registrationId: rec.id,
        field: entry.field,
        oldValue: curVal,
        newValue: restoreVal,
        note: `Vrácena změna pole „${entry.field}“ na hodnotu „${restoreVal}“ z auditu #${numId}`,
      });
    } else if (entry.action === 'create') {
      const rec = getRegistration(entry.registration_id);
      if (rec) {
        deleteRegistration(rec.id);
        result = { type: 'delete', id: rec.id, note: `Odstraněn vytvořený účastník #${rec.seq_id || rec.id}` };
        audit({
          actor,
          action: 'revert',
          registrationId: rec.id,
          note: `Vráceno vytvoření účastníka #${rec.seq_id || rec.id} z auditu #${numId} (smazáno)`,
        });
      }
    } else {
      throw new Error(`Tento typ akce (${entry.action}) nelze automaticky vrátit.`);
    }

    // Označíme auditní záznam jako vrácený
    db.prepare('UPDATE audit_log SET reverted_at = ?, reverted_by = ? WHERE id = ?').run(now, actor, numId);

    return result;
  });
}

/**
 * Hromadný návrat v čase: vrátí všechny akce od nejnovější zpět až k zadanému targetAuditId.
 */
export function rollbackAuditTo(targetAuditId, actor) {
  const targetId = Number(targetAuditId);
  if (!targetId) throw new Error('Neplatné cílové ID v audit logu.');

  return tx(() => {
    // Všechny akce od nejnovější až po targetId (včetně targetId)
    const entries = db.prepare(`
      SELECT * FROM audit_log
      WHERE id >= ? AND action IN ('update', 'conflict', 'delete', 'create') AND (reverted_at IS NULL OR reverted_at = '')
      ORDER BY id DESC
    `).all(targetId);

    if (!entries.length) {
      throw new Error('Žádné akce k vrácení nebyly nalezeny (nebo již byly vráceny).');
    }

    const results = [];
    for (const entry of entries) {
      try {
        const r = revertAuditAction(entry.id, actor);
        results.push({ auditId: entry.id, action: entry.action, ...r });
      } catch (err) {
        console.warn(`[rollback] Chyba při vrácení auditní akce #${entry.id}:`, err.message);
      }
    }

    audit({
      actor,
      action: 'rollback_point',
      note: `Hromadný návrat v čase k auditu #${targetId}: úspěšně vráceno ${results.length} akcí.`,
    });

    return { targetId, count: results.length, results };
  });
}

export function kvGet(key, fallback = null) {
  const r = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
  if (!r) return fallback;
  try {
    return JSON.parse(r.value);
  } catch {
    return fallback;
  }
}

export function kvSet(key, value) {
  db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    JSON.stringify(value)
  );
}

// -------------------------------------------------------- E-mail a šablony ----
export const DEFAULT_EMAIL_CONFIG = {
  smtpHost: 'smtp.gmail.com',
  smtpPort: 465,
  smtpSecure: true,
  smtpUser: '',
  smtpPass: '',
  senderName: 'MC 2026 Tým',
  senderEmail: '',
  bankAccount: '123456789/0100',
  bankIban: '',
  bankCurrency: 'CZK',
  defaultAmount: 800,
  ticketPricing: {
    Standard: 800,
    Student: 500,
    VIP: 1500
  },
  autoConfirmEnabled: true,
  simulationMode: true
};

export function getEmailConfig() {
  const stored = kvGet('email_config', {});
  const merged = {
    ...DEFAULT_EMAIL_CONFIG,
    ...stored,
    ticketPricing: { ...DEFAULT_EMAIL_CONFIG.ticketPricing, ...(stored.ticketPricing || {}) }
  };
  if (!merged.smtpHost && process.env.SMTP_HOST) merged.smtpHost = process.env.SMTP_HOST;
  if (!merged.smtpPort && process.env.SMTP_PORT) merged.smtpPort = Number(process.env.SMTP_PORT);
  if (!merged.smtpUser && process.env.SMTP_USER) merged.smtpUser = process.env.SMTP_USER;
  if (!merged.smtpPass && process.env.SMTP_PASS) merged.smtpPass = process.env.SMTP_PASS;
  if (!merged.senderEmail) merged.senderEmail = merged.smtpUser || process.env.SMTP_FROM || '';
  if (!merged.bankAccount && process.env.BANK_ACCOUNT) merged.bankAccount = process.env.BANK_ACCOUNT;
  if (!merged.smtpUser || !merged.smtpPass) {
    merged.simulationMode = true;
  }
  return merged;
}

export function saveEmailConfig(cfg) {
  const current = getEmailConfig();
  const next = {
    ...current,
    ...cfg,
    ticketPricing: {
      ...current.ticketPricing,
      ...(cfg.ticketPricing || {})
    }
  };
  kvSet('email_config', next);

  // Uložíme konfiguraci do .env souboru (trvalá paměť), mimo automatické unit testy
  if (!process.env.NODE_TEST_CONTEXT && process.env.NODE_ENV !== 'test') {
    try {
      const envUpdates = {};
      if (next.smtpHost) envUpdates.SMTP_HOST = next.smtpHost;
      if (next.smtpPort) envUpdates.SMTP_PORT = next.smtpPort;
      if (next.smtpUser) envUpdates.SMTP_USER = next.smtpUser;
      if (next.smtpPass) envUpdates.SMTP_PASS = next.smtpPass;
      if (next.senderEmail) envUpdates.SMTP_FROM = next.senderEmail;
      if (next.bankAccount) envUpdates.BANK_ACCOUNT = next.bankAccount;
      if (Object.keys(envUpdates).length > 0) {
        updateEnvFile(envUpdates);
      }
    } catch (err) {
      console.warn('[saveEmailConfig] Upozornění: zápis do .env se nezdařil:', err.message);
    }
  }

  return getEmailConfig();
}

export function allEmailTemplates() {
  return db.prepare('SELECT * FROM email_templates ORDER BY id ASC').all();
}

export function getEmailTemplate(idOrKey) {
  if (typeof idOrKey === 'number' || /^\d+$/.test(String(idOrKey))) {
    return db.prepare('SELECT * FROM email_templates WHERE id = ?').get(Number(idOrKey));
  }
  return db.prepare('SELECT * FROM email_templates WHERE key = ?').get(String(idOrKey));
}

export function saveEmailTemplate({ id, key, name, subject, body }) {
  const now = nowLocal();
  if (id) {
    db.prepare(`
      UPDATE email_templates
      SET name = ?, subject = ?, body = ?, updated_at = ?
      WHERE id = ?
    `).run(name, subject, body, now, id);
    return getEmailTemplate(id);
  }
  const safeKey = key || 'tpl_' + Date.now();
  const info = db.prepare(`
    INSERT INTO email_templates (key, name, subject, body, is_system, created_at, updated_at)
    VALUES (?, ?, ?, ?, 0, ?, ?)
  `).run(safeKey, name, subject, body, now, now);
  return getEmailTemplate(info.lastInsertRowid);
}

export function deleteEmailTemplate(id) {
  const tpl = getEmailTemplate(id);
  if (!tpl) throw new Error('Šablona nenalezena.');
  if (tpl.is_system) throw new Error('Systémové šablony nelze smazat.');
  db.prepare('DELETE FROM email_templates WHERE id = ?').run(id);
  return tpl;
}


