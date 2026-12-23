// =============================================================================
//  Layer 1 Data Repository: Audit Log Queries & Mutations (ADR-001, ADR-002, ADR-004)
// =============================================================================

import { db, tx } from '../../db.js';
import { nowLocal } from '../../validate.js';
import {
  findRegistrationById,
  updateRegistrationField,
  deleteRegistration,
  restoreRegistration,
  isNfcUidTaken,
  isUpdatableRegistrationColumn
} from './registrations.repo.js';

/**
 * Paginated query of audit_log entries with optional registrationId and actor filters.
 * @param {{ page?: number, pageSize?: number, registrationId?: number|string, actor?: string }} [filters={}]
 * @returns {{ total: number, page: number, pages: number, rows: object[] }}
 */
export function queryAuditLogs({ page = 1, pageSize = 100, registrationId = null, actor = null } = {}) {
  const safePage = Math.max(1, Number(page) || 1);
  const safePageSize = Math.max(1, Number(pageSize) || 100);
  const where = [];
  const args = [];

  if (registrationId) {
    where.push('registration_id = ?');
    args.push(Number(registrationId));
  }
  if (actor) {
    where.push('actor LIKE ?');
    args.push(`%${actor}%`);
  }

  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = db.prepare(`SELECT COUNT(*) AS n FROM audit_log ${w}`).get(...args).n;
  const rows = db
    .prepare(`SELECT * FROM audit_log ${w} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .all(...args, safePageSize, (safePage - 1) * safePageSize);

  return {
    total,
    page: safePage,
    pages: Math.max(1, Math.ceil(total / safePageSize)),
    rows
  };
}

/**
 * Jeden záznam audit_log podle ID.
 * @param {number|string} id
 * @returns {object|null}
 */
export function findAuditEntry(id) {
  return db.prepare('SELECT * FROM audit_log WHERE id = ?').get(Number(id)) || null;
}

/**
 * Poslední změna pole registrace před daným záznamem auditu.
 * @param {number} registrationId
 * @param {string} field
 * @param {number} beforeId
 * @returns {object|null}
 */
export function findPreviousFieldEntry(registrationId, field, beforeId) {
  return db.prepare(`
    SELECT * FROM audit_log
    WHERE registration_id = ? AND field = ? AND id < ?
      AND action IN ('update', 'conflict')
      AND (reverted_at IS NULL OR reverted_at = '')
    ORDER BY id DESC LIMIT 1
  `).get(Number(registrationId), field, Number(beforeId)) || null;
}

/**
 * Nevrácené akce od nejnovější po targetId (včetně), které hromadný návrat v čase vrátí.
 * Smazání registrace, jejíž vytvoření v rozsahu už bylo vráceno, vynechá: v cílovém bodě neexistovala.
 * @param {number} targetId
 * @returns {object[]}
 */
export function listRollbackEntries(targetId) {
  return db.prepare(`
    SELECT * FROM audit_log
    WHERE id >= ? AND action IN ('update', 'conflict', 'delete', 'create') AND (reverted_at IS NULL OR reverted_at = '')
      AND (action != 'delete' OR COALESCE(registration_id, 0) NOT IN (
        SELECT registration_id FROM audit_log
        WHERE id >= ? AND action = 'create' AND registration_id IS NOT NULL AND reverted_at != ''
      ))
    ORDER BY id DESC
  `).all(Number(targetId), Number(targetId));
}

/**
 * Data registrací pro maskování auditu (ADR-003): aktuální řádek, u smazaných poslední snapshot.
 * @param {number[]} ids
 * @returns {Map<number, object>}
 */
export function getAuditRegistrationRecords(ids) {
  const unique = [...new Set(ids.map(Number).filter((n) => n > 0))];
  const out = new Map();
  if (!unique.length) return out;
  const marks = unique.map(() => '?').join(',');
  for (const r of db.prepare(`SELECT * FROM registrations WHERE id IN (${marks})`).all(...unique)) out.set(r.id, r);
  const missing = unique.filter((id) => !out.has(id));
  if (missing.length) {
    const snaps = db.prepare(`
      SELECT registration_id, old_value FROM audit_log
      WHERE action = 'delete' AND old_value IS NOT NULL AND registration_id IN (${missing.map(() => '?').join(',')})
      ORDER BY id DESC
    `).all(...missing);
    for (const s of snaps) {
      if (out.has(s.registration_id)) continue;
      try { out.set(s.registration_id, JSON.parse(s.old_value)); } catch {}
    }
  }
  return out;
}

/**
 * Deletes a single entry from audit_log inside tx().
 * @param {number} id
 * @returns {boolean} true if a row was deleted
 */
export function deleteAuditEntry(id) {
  const info = tx(() => db.prepare('DELETE FROM audit_log WHERE id = ?').run(Number(id)));
  return info.changes > 0;
}

/**
 * Clears audit_log inside tx(), but keeps the delete snapshots of registrations that are still
 * deleted (ADR-002), so Time-Travel can restore them later.
 * @returns {number} Number of kept snapshot entries
 */
export function clearAllAuditLogs() {
  return tx(() => {
    db.prepare(`
      DELETE FROM audit_log
      WHERE NOT (action = 'delete' AND old_value IS NOT NULL AND reverted_at IS NULL
        AND registration_id IN (SELECT id FROM deleted_registrations))
    `).run();
    return db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n;
  });
}

/**
 * Zapíše nový záznam do tabulky audit_log uvnitř tx().
 * @param {object} [entry={}]
 * @param {string} entry.actor
 * @param {string} entry.action
 * @param {number|null} [entry.registrationId=null]
 * @param {string|null} [entry.field=null]
 * @param {string|null} [entry.oldValue=null]
 * @param {string|null} [entry.newValue=null]
 * @param {string|null} [entry.note=null]
 */
export function insertAuditEntry({
  actor,
  action,
  registrationId = null,
  field = null,
  oldValue = null,
  newValue = null,
  note = null
} = {}) {
  tx(() => {
    db.prepare(
      'INSERT INTO audit_log (ts, actor, action, registration_id, field, old_value, new_value, note) VALUES (?,?,?,?,?,?,?,?)'
    ).run(nowLocal(), actor, action, registrationId, field, oldValue, newValue, note);
  });
}

/** Přečte snapshot smazané registrace, chybějící nebo poškozený odmítne. */
function parseDeleteSnapshot(entry) {
  if (!entry.old_value) throw new Error('Pro smazanou registraci chybí záloha dat v audit logu.');
  try {
    return JSON.parse(entry.old_value);
  } catch {
    throw new Error('Nepodařilo se přečíst zálohu smazaných dat.');
  }
}

const formExists = (formId) => Boolean(db.prepare('SELECT 1 FROM forms WHERE id = ?').get(formId));

/**
 * Krok hromadného návratu, který už nemá co vrátit: registrace nebo její ročník neexistuje, otázka
 * byla zrušena, nebo smazaná registrace mezitím žije. Vše ostatní musí projít, jinak návrat selže celý.
 */
function isRollbackStepObsolete(entry) {
  if (entry.action === 'delete') {
    const rec = parseDeleteSnapshot(entry);
    return !formExists(Number(rec?.form_id || 1)) || Boolean(findRegistrationById(rec?.id ?? null));
  }
  if (!findRegistrationById(entry.registration_id)) return true;
  return entry.action !== 'create' && !isUpdatableRegistrationColumn(entry.field);
}

/**
 * Vrátí jednu konkrétní akci v audit logu (obnoví smazaného, vrátí editované pole, smaže vytvořeného).
 * @param {number|string} auditId
 * @param {string} actor
 * @returns {object|null}
 */
export function revertAuditAction(auditId, actor) {
  const numId = Number(auditId);
  if (!numId) throw new Error('Neplatné ID auditního záznamu.');

  return tx(() => {
    const entry = db.prepare('SELECT * FROM audit_log WHERE id = ?').get(numId);
    if (!entry) throw new Error('Auditní záznam nebyl nalezen.');
    if (entry.reverted_at) throw new Error('Tento záznam již byl vrácen.');

    let result = null;
    const now = nowLocal();

    if (entry.action === 'delete') {
      const rec = parseDeleteSnapshot(entry);
      const formId = Number(rec?.form_id || 1);
      if (!formExists(formId)) {
        throw new Error(`Databáze/ročník #${formId} této registrace byl smazán – registraci nelze obnovit (data zůstávají v audit logu).`);
      }
      const restored = restoreRegistration(rec);
      const restoredSeq = restored.seq_id;
      const renumbered = Number(restoredSeq) !== Number(rec.seq_id || rec.id) ? ` – původní #${rec.seq_id} mezitím patří jinému záznamu, nové číslo #${restoredSeq}` : '';
      const nfcDropped = rec.nfc_uid && !restored.nfc_uid ? ' – bez NFC visačky, mezitím patří jinému účastníkovi' : '';
      // Vrácené vytvoření po obnově znovu platí, aby ho šlo vrátit i hromadným návratem.
      db.prepare("UPDATE audit_log SET reverted_at = NULL, reverted_by = NULL WHERE registration_id = ? AND action = 'create'").run(rec.id);
      result = { type: 'restore', id: rec.id, seqId: restoredSeq, name: `${rec.first_name} ${rec.last_name}` };
      insertAuditEntry({
        actor,
        action: 'revert',
        registrationId: rec.id,
        note: `Obnoven smazaný účastník #${restoredSeq} (${rec.first_name} ${rec.last_name}) z auditu #${numId}${renumbered}${nfcDropped}`,
      });
    } else if (entry.action === 'update' || entry.action === 'conflict') {
      if (!entry.field) throw new Error('Auditní záznam neobsahuje název pole.');
      const rec = findRegistrationById(entry.registration_id);
      if (!rec) throw new Error(`Registrace #${entry.registration_id} neexistuje (byla smazána). Nejprve obnovte její smazání.`);

      const curVal = String(rec[entry.field] ?? '');
      const restoreVal = entry.old_value ?? '';
      if (entry.field === 'nfc_uid' && isNfcUidTaken(restoreVal, rec.id)) {
        throw new Error('Původní NFC visačka mezitím patří jinému účastníkovi.');
      }
      updateRegistrationField(rec.id, entry.field, restoreVal);
      result = { type: 'update', id: rec.id, field: entry.field, from: curVal, to: restoreVal };
      insertAuditEntry({
        actor,
        action: 'revert',
        registrationId: rec.id,
        field: entry.field,
        oldValue: curVal,
        newValue: restoreVal,
        note: `Vrácena změna pole „${entry.field}“ na hodnotu „${restoreVal}“ z auditu #${numId}`,
      });
    } else if (entry.action === 'create') {
      const rec = findRegistrationById(entry.registration_id);
      if (!rec) throw new Error(`Registrace #${entry.registration_id} už neexistuje, její vytvoření nelze vrátit.`);
      deleteRegistration(rec.id);
      result = { type: 'delete', id: rec.id, note: `Odstraněn vytvořený účastník #${rec.seq_id || rec.id}` };
      // ADR-002: běžný záznam o smazání se snapshotem, aby šel účastník znovu obnovit.
      insertAuditEntry({
        actor,
        action: 'delete',
        registrationId: rec.id,
        oldValue: JSON.stringify(rec),
        note: `Vráceno vytvoření účastníka #${rec.seq_id || rec.id} z auditu #${numId} (smazáno)`,
      });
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
 * Buď projde celý, nebo nezmění nic (ADR-001); kroky, které už nemají co vrátit, přeskočí a vypíše.
 * @param {number|string} targetAuditId
 * @param {string} actor
 * @returns {{ targetId: number, count: number, skipped: number, results: object[] }}
 */
export function rollbackAuditTo(targetAuditId, actor) {
  const targetId = Number(targetAuditId);
  if (!targetId) throw new Error('Neplatné cílové ID v audit logu.');

  return tx(() => {
    // Všechny akce od nejnovější až po targetId (včetně targetId)
    const entries = listRollbackEntries(targetId);

    if (!entries.length) {
      throw new Error('Žádné akce k vrácení nebyly nalezeny (nebo již byly vráceny).');
    }

    const results = [];
    const skippedIds = [];
    for (const entry of entries) {
      try {
        if (isRollbackStepObsolete(entry)) {
          skippedIds.push(entry.id);
          continue;
        }
        const r = revertAuditAction(entry.id, actor);
        results.push({ auditId: entry.id, action: entry.action, ...r });
      } catch (err) {
        throw new Error(
          `Návrat v čase se neprovedl, nic se nezměnilo. Nelze vrátit auditní záznam #${entry.id} (registrace #${entry.registration_id ?? '?'}): ${err.message}`,
          { cause: err }
        );
      }
    }
    if (!results.length) {
      throw new Error('Žádnou z akcí už nelze vrátit – registrace, ročník nebo pole neexistuje.');
    }
    const skippedNote = skippedIds.length
      ? ` Přeskočeno ${skippedIds.length} (už není co vrátit): ${skippedIds.slice(0, 20).map((id) => `#${id}`).join(', ')}${skippedIds.length > 20 ? ' …' : ''}.`
      : '';

    insertAuditEntry({
      actor,
      action: 'rollback_point',
      note: `Hromadný návrat v čase k auditu #${targetId}: úspěšně vráceno ${results.length} akcí.${skippedNote}`,
    });

    return { targetId, count: results.length, skipped: skippedIds.length, results };
  });
}
