// =============================================================================
//  Layer 1 Data Repository: Payments (importy výpisů, platby, alokace) – issue #189
// =============================================================================

import { db, tx, kvGet, kvSet, bumpSheetsSyncRevision } from '../../db.js';
import { nowLocal } from '../../validate.js';
import { DEFAULT_DUE_DAYS } from '../../domain/payment-matching.js';

const SETTINGS_KEY = 'payment_settings';
const REG_COLS = 'id, seq_id, form_id, first_name, last_name, total_price, sponsor_support, created_at, payment_status, payment_status_auto, internal_note';

/** @returns {{ dueDays: number }} */
export function getPaymentSettings() {
  const raw = kvGet(SETTINGS_KEY, {}) || {};
  const dueDays = Number(raw.dueDays);
  return { dueDays: Number.isInteger(dueDays) && dueDays >= 1 && dueDays <= 365 ? dueDays : DEFAULT_DUE_DAYS };
}

/**
 * @param {{ dueDays: unknown }} input
 * @returns {{ dueDays: number }}
 */
export function savePaymentSettings({ dueDays } = {}) {
  const n = Number(dueDays);
  if (!Number.isInteger(n) || n < 1 || n > 365) throw new Error('Splatnost musí být celé číslo od 1 do 365 dnů.');
  kvSet(SETTINGS_KEY, { dueDays: n });
  return { dueDays: n };
}

// ------------------------------------------------------------ imports ----

export function insertImport({ fileName, docNumber, statementDate, rowCount, formId, actor }) {
  return tx(() => Number(db.prepare(`
    INSERT INTO payment_imports (file_name, doc_number, statement_date, row_count, form_id, created_at, actor)
    VALUES (?,?,?,?,?,?,?)
  `).run(fileName || '', docNumber || '', statementDate || '', rowCount || 0, formId ?? null, nowLocal(), actor || '').lastInsertRowid));
}

export function getImport(id) {
  return db.prepare('SELECT * FROM payment_imports WHERE id = ?').get(Number(id));
}

/** Newest first. */
export function listImports(limit = 50) {
  return db.prepare('SELECT * FROM payment_imports ORDER BY id DESC LIMIT ?').all(limit);
}

export function markImportReverted(id) {
  tx(() => db.prepare('UPDATE payment_imports SET reverted_at = ? WHERE id = ?').run(nowLocal(), Number(id)));
}

/** Max statement_date of non-reverted imports ('' if none). */
export function getLastStatementDate() {
  return db.prepare("SELECT MAX(statement_date) AS d FROM payment_imports WHERE reverted_at = ''").get()?.d || '';
}

export function getLastImportAt() {
  return db.prepare("SELECT MAX(created_at) AS d FROM payment_imports WHERE reverted_at = ''").get()?.d || '';
}

// ----------------------------------------------------------- payments ----

export function insertPayment({ importId, rowNumber, bookingDate, docNumber, text, payerKey, amount, currency, fingerprint, state, method }) {
  return tx(() => {
    const now = nowLocal();
    return Number(db.prepare(`
      INSERT INTO payments (import_id, row_number, booking_date, doc_number, text, payer_key, amount, currency, fingerprint, state, method, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(importId, rowNumber || 0, bookingDate || '', docNumber || '', text || '', payerKey || '', amount, currency || 'CZK',
      fingerprint, state || 'unmatched', method || '', now, now).lastInsertRowid);
  });
}

export function getPayment(id) {
  return db.prepare('SELECT * FROM payments WHERE id = ?').get(Number(id));
}

/** Payments of non-reverted imports waiting for a decision. */
export function listUnresolvedPayments() {
  return db.prepare(`
    SELECT p.* FROM payments p JOIN payment_imports i ON i.id = p.import_id
    WHERE i.reverted_at = '' AND p.state IN ('unmatched', 'duplicate')
    ORDER BY p.id
  `).all();
}

export function setPaymentState(id, state, method = '') {
  tx(() => db.prepare('UPDATE payments SET state = ?, method = ?, updated_at = ? WHERE id = ?').run(state, method, nowLocal(), Number(id)));
}

export function deletePaymentsByImport(importId) {
  tx(() => {
    db.prepare('DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM payments WHERE import_id = ?)').run(Number(importId));
    db.prepare('DELETE FROM payments WHERE import_id = ?').run(Number(importId));
  });
}

/** @param {string[]} list @returns {Set<string>} */
export function existingFingerprints(list) {
  const found = new Set();
  const stmt = db.prepare('SELECT 1 FROM payments WHERE fingerprint = ?');
  for (const fp of list || []) if (stmt.get(fp)) found.add(fp);
  return found;
}

/** Same payer + amount in another non-reverted import (possible duplicate). */
export function findOtherImportPayment(payerKey, amount) {
  return db.prepare(`
    SELECT p.* FROM payments p JOIN payment_imports i ON i.id = p.import_id
    WHERE i.reverted_at = '' AND p.payer_key = ? AND ABS(p.amount - ?) < 0.005 LIMIT 1
  `).get(payerKey, amount);
}

// -------------------------------------------------------- allocations ----

export function insertAllocation(paymentId, registrationId, amount) {
  tx(() => db.prepare('INSERT INTO payment_allocations (payment_id, registration_id, amount) VALUES (?,?,?)')
    .run(Number(paymentId), Number(registrationId), amount));
}

export function deleteAllocationsByPayment(paymentId) {
  tx(() => db.prepare('DELETE FROM payment_allocations WHERE payment_id = ?').run(Number(paymentId)));
}

export function listAllocationsByPayment(paymentId) {
  return db.prepare('SELECT * FROM payment_allocations WHERE payment_id = ? ORDER BY id').all(Number(paymentId));
}

/** Registration ids touched by allocations of an import. */
export function listRegistrationIdsByImport(importId) {
  return db.prepare(`
    SELECT DISTINCT a.registration_id AS id FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
    WHERE p.import_id = ?
  `).all(Number(importId)).map((r) => r.id);
}

/** Registration ids that have any allocation or an auto-set status (optionally filtered by formId). */
export function listRegistrationIdsForRecheck(formId = null) {
  const n = Number(formId);
  if (Number.isInteger(n) && n > 0) {
    return db.prepare(`
      SELECT id FROM registrations
      WHERE form_id = ? AND (payment_status_auto = 1 OR id IN (SELECT registration_id FROM payment_allocations))
    `).all(n).map((r) => r.id);
  }
  return db.prepare(`
    SELECT id FROM registrations WHERE payment_status_auto = 1
    UNION SELECT DISTINCT registration_id FROM payment_allocations
  `).all().map((r) => r.id);
}

/** @returns {Map<number, number>} registration id -> sum of allocations of non-reverted matched payments */
export function getPaidTotalsByRegistration() {
  const rows = db.prepare(`
    SELECT a.registration_id AS id, SUM(a.amount) AS total
    FROM payment_allocations a
    JOIN payments p ON p.id = a.payment_id
    JOIN payment_imports i ON i.id = p.import_id
    WHERE p.state = 'matched' AND i.reverted_at = ''
    GROUP BY a.registration_id
  `).all();
  return new Map(rows.map((r) => [r.id, Number(r.total) || 0]));
}

/** @returns {Map<string, number[]>} payer_key -> registration ids of the LATEST manual payment of that payer */
export function getAliasMap() {
  const rows = db.prepare(`
    SELECT p.id, p.payer_key FROM payments p JOIN payment_imports i ON i.id = p.import_id
    WHERE p.method = 'manual' AND p.state = 'matched' AND i.reverted_at = '' AND p.payer_key <> ''
    ORDER BY p.id
  `).all();
  const latest = new Map();
  for (const r of rows) latest.set(r.payer_key, r.id);
  const alloc = db.prepare('SELECT registration_id FROM payment_allocations WHERE payment_id = ? ORDER BY id');
  const map = new Map();
  for (const [key, paymentId] of latest) {
    const ids = alloc.all(paymentId).map((a) => a.registration_id);
    if (ids.length) map.set(key, ids);
  }
  return map;
}

// ------------------------------------------------------ registrations ----

/** Sets status computed by the payments module and marks it as automatic. */
export function setAutoPaymentStatus(id, status) {
  tx(() => {
    db.prepare('UPDATE registrations SET payment_status = ?, payment_status_auto = 1, updated_at = ? WHERE id = ?')
      .run(status, nowLocal(), Number(id));
    bumpSheetsSyncRevision();
  });
}

/** Registration rows used for matching and overview (optionally limited to one form). */
export function listRegistrationsForPayments(formId = null) {
  if (formId) return db.prepare(`SELECT ${REG_COLS} FROM registrations WHERE form_id = ? ORDER BY id`).all(Number(formId));
  return db.prepare(`SELECT ${REG_COLS} FROM registrations ORDER BY id`).all();
}

export function getRegistrationForPayments(id) {
  return db.prepare(`SELECT ${REG_COLS} FROM registrations WHERE id = ?`).get(Number(id));
}

/** Sum of allocations of non-reverted matched payments for one registration. */
export function getPaidTotal(registrationId) {
  const row = db.prepare(`
    SELECT SUM(a.amount) AS total
    FROM payment_allocations a
    JOIN payments p ON p.id = a.payment_id
    JOIN payment_imports i ON i.id = p.import_id
    WHERE a.registration_id = ? AND p.state = 'matched' AND i.reverted_at = ''
  `).get(Number(registrationId));
  return Number(row?.total) || 0;
}
