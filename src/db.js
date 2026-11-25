import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config, updateEnvFile } from './config.js';
import { FIELDS, COLUMN_KEYS } from './fields.js';
import { nowLocal } from './validate.js';
import { MIGRATIONS, syncRegistrationColumns, runMigrations as runDbMigrations, getAppliedMigrations as getDbAppliedMigrations } from './db/migrations.js';

export { MIGRATIONS };

fs.mkdirSync(config.dataDir, { recursive: true });
export const DB_FILE = config.dbPath || path.join(config.dataDir, 'app.db');
if (DB_FILE !== ':memory:') fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
export const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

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

const reloadCustomFields = (targetDb = db) => syncRegistrationColumns(targetDb);
export const getAppliedMigrations = (targetDb = db) => getDbAppliedMigrations(targetDb);
export const runMigrations = (targetDb = db, txFn = tx, migrations = MIGRATIONS) => runDbMigrations(targetDb, txFn, migrations);

// ------------------------------------------------------ schéma a migrace ----
runMigrations(db, tx);
reloadCustomFields(db);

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

  bumpSheetsSyncRevision();
  return finalKey;
}

export function deleteCustomField(key) {
  const existing = db.prepare('SELECT * FROM custom_fields WHERE key = ?').get(key);
  if (!existing) throw new Error('Toto vlastní pole neexistuje (standardní pole nelze smazat, pouze vypnout ve formuláři).');
  db.prepare('DELETE FROM custom_fields WHERE key = ?').run(key);
  reloadCustomFields();
  bumpSheetsSyncRevision();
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

export function createForm({ slug, title, description = '', sheetTab = '', layoutMode = 'steps', fieldsConfig = {} }) {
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

  const finalLayout = 'steps';
  const finalCfg = typeof fieldsConfig === 'string' ? fieldsConfig : JSON.stringify(fieldsConfig || {});
  const r = db.prepare(`
    INSERT INTO forms (slug, title, description, sheet_tab, is_active, layout_mode, fields_config, created_at)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?)
  `).run(finalSlug, title, description, finalTab, finalLayout, finalCfg, nowLocal());
  bumpSheetsSyncRevision();
  return Number(r.lastInsertRowid);
}

export function updateForm(id, { title, description, slug, sheetTab, isActive, layoutMode, fieldsConfig }) {
  const f = getForm(id);
  if (!f) return null;
  const nextLayout = 'steps';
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
  bumpSheetsSyncRevision();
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
    db.prepare('DELETE FROM registrations WHERE form_id = ?').run(numId);
    db.prepare('DELETE FROM forms WHERE id = ?').run(numId);
    bumpSheetsSyncRevision();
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
  bumpSheetsSyncRevision();
  return Number(r.lastInsertRowid);
}

export function updateRegistrationField(id, key, value) {
  if (!COLUMN_KEYS.includes(key) && !['nfc_uid', 'checked_in_at', 'kiosk_message', 'internal_note'].includes(key)) throw new Error('Neznámý sloupec');
  db.prepare(`UPDATE registrations SET "${key}" = ?, updated_at = ? WHERE id = ?`).run(value, nowLocal(), id);
  bumpSheetsSyncRevision();
}

export function deleteRegistration(id) {
  return tx(() => {
    const rec = db.prepare('SELECT * FROM registrations WHERE id = ?').get(id);
    db.prepare('DELETE FROM registrations WHERE id = ?').run(id);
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
    bumpSheetsSyncRevision();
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
    bumpSheetsSyncRevision();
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
  tx(() => db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value)));
}
export const getSheetsSyncRevision = () => Number(kvGet('sheets_sync_rev', 1)) || 1;
export function bumpSheetsSyncRevision() {
  return tx(() => { const next = getSheetsSyncRevision() + 1; kvSet('sheets_sync_rev', next); return next; });
}

// -------------------------------------------------------- E-mail a šablony ----
const DEFAULT_EMAIL_CONFIG = {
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
