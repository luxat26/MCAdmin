// =============================================================================
//  Layer 1 Data Repository: Registrations (registrace účastníků, ADR-001/002)
// =============================================================================

import { db, tx, kvGet, kvSet, bumpSheetsSyncRevision } from '../../db.js';
import { FIELDS, COLUMN_KEYS } from '../../fields.js';
import { nowLocal } from '../../validate.js';

/**
 * Vyhledá registraci podle interního ID.
 * @param {number|string} id
 * @returns {object|null}
 */
export function findRegistrationById(id) {
  return db.prepare('SELECT * FROM registrations WHERE id = ?').get(id) ?? null;
}

/**
 * Vyhledá registraci podle ID formuláře a pořadového čísla seq_id.
 * @param {number|string} formId
 * @param {number|string} seqId
 * @returns {object|null}
 */
export function findRegistrationBySeq(formId, seqId) {
  return db.prepare('SELECT * FROM registrations WHERE form_id = ? AND seq_id = ?').get(Number(formId), Number(seqId)) ?? null;
}

/**
 * Vrátí seznam registrací (pro všechny formuláře nebo filtrovaný podle formId).
 * @param {number|string|null} [formId=null]
 * @returns {object[]}
 */
export function listRegistrations(formId = null) {
  if (formId && formId !== 'all') {
    return db.prepare('SELECT * FROM registrations WHERE form_id = ? ORDER BY seq_id ASC, id ASC').all(Number(formId));
  }
  return db.prepare('SELECT * FROM registrations ORDER BY id ASC').all();
}

/**
 * Další volné seq_id formuláře: nad živými čísly i tombstony smazaných, takže se smazané
 * číslo (a s ním variabilní symbol) nikdy znovu nepřidělí (#266).
 * @param {number} formId
 * @returns {number}
 */
function nextSeqId(formId) {
  const live = Number(db.prepare('SELECT COALESCE(MAX(seq_id), 0) AS m FROM registrations WHERE form_id = ?').get(formId)?.m || 0);
  const deleted = kvGet(`deleted_seq_form_${formId}`, []).map(Number).filter(Number.isFinite);
  return Math.max(live, ...deleted, 0) + 1;
}

/**
 * Vloží novou registraci do DB uvnitř tx(), automaticky přidělí seq_id v rámci formuláře.
 * @param {object} data
 * @param {object} [options={}]
 * @param {string} [options.createdAt]
 * @param {string} [options.gdpr='Ano']
 * @param {number} [options.formId=1]
 * @param {number|null} [options.seqId=null]
 * @returns {number} ID nově vložené registrace
 */
export function insertRegistration(data, { createdAt = nowLocal(), gdpr = 'Ano', formId = 1, seqId = null } = {}) {
  return tx(() => {
    const targetFormId = Number(formId) || 1;
    const nextSeq = seqId && Number(seqId) > 0 ? Number(seqId) : nextSeqId(targetFormId);
    const keys = FIELDS.map((f) => f.key);
    const cols = ['created_at', 'updated_at', 'gdpr_consent', 'form_id', 'seq_id', ...keys].map((k) => `"${k}"`).join(',');
    const qs = new Array(keys.length + 5).fill('?').join(',');
    const r = db
      .prepare(`INSERT INTO registrations (${cols}) VALUES (${qs})`)
      .run(createdAt, createdAt, gdpr, targetFormId, nextSeq, ...keys.map((k) => data[k] ?? ''));
    bumpSheetsSyncRevision();
    return Number(r.lastInsertRowid);
  });
}

/**
 * Upraví hodnotu jednoho povoleného sloupce registrace a aktualizuje updated_at.
 * @param {number|string} id
 * @param {string} key
 * @param {string|number} value
 */
export function updateRegistrationField(id, key, value) {
  if (!COLUMN_KEYS.includes(key) && !['nfc_uid', 'checked_in_at', 'kiosk_message', 'internal_note'].includes(key)) {
    throw new Error('Neznámý sloupec');
  }
  tx(() => {
    const autoReset = key === 'payment_status' ? ', payment_status_auto = 0' : '';
    db.prepare(`UPDATE registrations SET "${key}" = ?${autoReset}, updated_at = ? WHERE id = ?`).run(value, nowLocal(), id);
    bumpSheetsSyncRevision();
  });
}

/**
 * Smaže registraci a zapíše tombstone do deleted_registrations + deleted_seq_form_* (ADR-002).
 * @param {number|string} id
 * @returns {object|undefined} Původní záznam registrace před smazáním
 */
export function deleteRegistration(id) {
  return tx(() => {
    const rec = db.prepare('SELECT * FROM registrations WHERE id = ?').get(id);
    db.prepare('DELETE FROM registrations WHERE id = ?').run(id);
    db.prepare('INSERT OR REPLACE INTO deleted_registrations (id, deleted_at) VALUES (?, ?)').run(id, nowLocal());
    if (rec && rec.seq_id) {
      // ADR-002: Uložíme i informaci o smazaném seq_id v rámci formuláře pro Google Sheets sync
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
 * Obnoví smazanou registraci v DB se všemi původními poli a ID a smaže tombstone (ADR-002).
 * @param {object} rec
 * @returns {object|null}
 */
export function restoreRegistration(rec) {
  if (!rec || !rec.id) throw new Error('Neplatná data pro obnovení registrace.');
  return tx(() => {
    const formId = Number(rec.form_id || 1);
    // #266: číslo mezitím patří jinému záznamu (starší data) → obnovit pod novým volným číslem.
    const taken = rec.seq_id && db.prepare('SELECT 1 FROM registrations WHERE form_id = ? AND seq_id = ? AND id != ?')
      .get(formId, Number(rec.seq_id), rec.id);
    if (taken) rec = { ...rec, seq_id: nextSeqId(formId) };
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

    // ADR-002: Odstraníme ID ze seznamu smazaných, aby jej Google Sheets sync nesmazal
    db.prepare('DELETE FROM deleted_registrations WHERE id = ?').run(rec.id);
    if (rec.seq_id) {
      const key = `deleted_seq_form_${rec.form_id || 1}`;
      const list = kvGet(key, []).filter((s) => Number(s) !== Number(rec.seq_id));
      kvSet(key, list);
    }
    bumpSheetsSyncRevision();
    return findRegistrationById(rec.id);
  });
}
