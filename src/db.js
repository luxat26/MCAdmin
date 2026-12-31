import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';
import { MIGRATIONS, syncRegistrationColumns, ensureUniqueSeqIndex, runMigrations as runDbMigrations, getAppliedMigrations as getDbAppliedMigrations } from './db/migrations.js';

export { MIGRATIONS };

fs.mkdirSync(config.dataDir, { recursive: true });
export const DB_FILE = config.dbPath || path.join(config.dataDir, 'app.db');
if (DB_FILE !== ':memory:') fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
export const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

// ------------------------------------------------------------- helpery ----
let txDepth = 0;

/**
 * Spustí funkci atomicky uvnitř re-entrantní SQLite transakce (BEGIN IMMEDIATE, ADR-001).
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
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

/**
 * Spustí migrační funkci s dočasně vypnutými cizími klíči uvnitř BEGIN IMMEDIATE (ADR-010).
 * Nelze volat uvnitř běžné transakce tx(); před COMMIT ověří PRAGMA foreign_key_check.
 * @template T
 * @param {() => T} fn
 * @param {import('node:sqlite').DatabaseSync} [targetDb=db]
 * @returns {T}
 */
export function txForeignKeysOff(fn, targetDb = db) {
  if (txDepth > 0) throw new Error('txForeignKeysOff nelze volat uvnitř běžné transakce.');
  targetDb.exec('PRAGMA foreign_keys = OFF');
  txDepth++;
  try {
    targetDb.exec('BEGIN IMMEDIATE');
    const r = fn();
    const fkErrors = targetDb.prepare('PRAGMA foreign_key_check').all();
    if (fkErrors.length) {
      throw new Error(`Porušení cizích klíčů po migraci: ${JSON.stringify(fkErrors.slice(0, 3))}`);
    }
    targetDb.exec('COMMIT');
    return r;
  } catch (e) {
    try { targetDb.exec('ROLLBACK'); } catch {}
    throw e;
  } finally {
    txDepth--;
    try { targetDb.exec('PRAGMA foreign_keys = ON'); } catch {}
  }
}

const reloadCustomFields = (targetDb = db) => syncRegistrationColumns(targetDb);
export const getAppliedMigrations = (targetDb = db) => getDbAppliedMigrations(targetDb);
export const runMigrations = (
  targetDb = db,
  txFn = tx,
  migrations = MIGRATIONS,
  txFkOffFn = txForeignKeysOff,
) => runDbMigrations(targetDb, txFn, migrations, txFkOffFn);

// ------------------------------------------------------ schéma a migrace ----
runMigrations(db, tx, MIGRATIONS, txForeignKeysOff);
{
  // #266: pojistka proti duplicitním číslům přihlášek; duplicity ve starých datech jen nahlásí.
  const seqIndex = tx(() => {
    reloadCustomFields(db);
    return ensureUniqueSeqIndex(db);
  });
  if (!seqIndex.created) {
    const list = seqIndex.duplicates.map((d) => `ročník ${d.form_id} #${d.seq_id} (${d.n}×)`).join(', ');
    console.warn(`[db] Duplicitní čísla přihlášek – UNIQUE index (form_id, seq_id) nevytvořen: ${list}. Vyřešte ručně (číslo je součástí VS).`);
  }
}

/**
 * Načte JSON hodnotu z tabulky kv podle klíče.
 * @param {string} key
 * @param {*} [fallback=null]
 * @returns {*}
 */
export function kvGet(key, fallback = null) {
  const r = db.prepare('SELECT value FROM kv WHERE key = ?').get(key);
  if (!r) return fallback;
  try {
    return JSON.parse(r.value);
  } catch {
    return fallback;
  }
}

/**
 * Uloží JSON hodnotu do tabulky kv uvnitř tx().
 * @param {string} key
 * @param {*} value
 */
export function kvSet(key, value) {
  tx(() => db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value)));
}

export const getSheetsSyncRevision = () => Number(kvGet('sheets_sync_rev', 1)) || 1;

/**
 * Zvýší revizi Google Sheets synchronizace o 1 uvnitř tx().
 * @returns {number}
 */
export function bumpSheetsSyncRevision() {
  return tx(() => { const next = getSheetsSyncRevision() + 1; kvSet('sheets_sync_rev', next); return next; });
}

// -------------------------------------------- zpětně kompatibilní re-exporty ----
export {
  listCustomFields,
  listCustomFields as allCustomFields,
  createCustomField,
  updateCustomField,
  deleteCustomField
} from './db/repos/custom-fields.repo.js';

export {
  listForms,
  listForms as allForms,
  findFormById,
  findFormById as getForm,
  findFormBySlug,
  findFormBySlug as getFormBySlug,
  createForm,
  updateForm,
  deleteForm,
  getCurrentEditionFormId,
  setCurrentEditionFormId
} from './db/repos/forms.repo.js';

export {
  findRegistrationById,
  findRegistrationById as getRegistration,
  findRegistrationBySeq,
  findRegistrationBySeq as getRegistrationBySeq,
  listRegistrations,
  listRegistrations as allRegistrations,
  insertRegistration,
  updateRegistrationField,
  deleteRegistration,
  restoreRegistration
} from './db/repos/registrations.repo.js';

export {
  insertAuditEntry,
  insertAuditEntry as audit,
  revertAuditAction,
  rollbackAuditTo
} from './db/repos/audit.repo.js';

export {
  getEmailConfig,
  saveEmailConfig,
  listEmailTemplates,
  listEmailTemplates as allEmailTemplates,
  findEmailTemplate,
  findEmailTemplate as getEmailTemplate,
  saveEmailTemplate,
  deleteEmailTemplate
} from './db/repos/email-templates.repo.js';
