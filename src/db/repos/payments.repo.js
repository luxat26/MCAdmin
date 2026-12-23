// =============================================================================
//  Layer 1 Data Repository: Payments (importy výpisů, platby, alokace) – issue #189
// =============================================================================

import { db, tx, kvGet, kvSet, bumpSheetsSyncRevision } from '../../db.js';
import { nowLocal } from '../../validate.js';
import { DEFAULT_DUE_DAYS } from '../../domain/payment-matching.js';

const SETTINGS_KEY = 'payment_settings';
const SKIPPED_ROWS_KEY = 'payment_skipped_rows';
const REG_COLS = 'id, seq_id, form_id, first_name, last_name, total_price, sponsor_support, created_at, payment_status, payment_status_auto, internal_note, nfc_uid';

// Edition of an import `i`. Imports without an edition (or of a deleted one) are shared: every edition sees them.
const SHARED_IMPORT = '(i.form_id IS NULL OR i.form_id NOT IN (SELECT id FROM forms))';
const HAS_REGISTRATION_IN_EDITION = `EXISTS (
  SELECT 1 FROM payment_allocations a JOIN registrations r ON r.id = a.registration_id WHERE a.payment_id = p.id AND r.form_id = ?)`;

/** Payment `p` belongs to the edition: by its import, or by a registration it is allocated to (older data). */
function paymentEditionFilter(formId) {
  return { sql: `(i.form_id = ? OR ${SHARED_IMPORT} OR ${HAS_REGISTRATION_IN_EDITION})`, args: [Number(formId), Number(formId)] };
}

/** Import `i` belongs to the edition, is shared, or (older data) holds a payment of its registration. */
function importEditionFilter(formId) {
  if (!formId) return { sql: '1 = 1', args: [] };
  return {
    sql: `(i.form_id = ? OR ${SHARED_IMPORT} OR EXISTS (SELECT 1 FROM payments p WHERE p.import_id = i.id AND ${HAS_REGISTRATION_IN_EDITION}))`,
    args: [Number(formId), Number(formId)],
  };
}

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

/** Newest first (optionally only imports of one edition). */
export function listImports(formId = null, limit = 50) {
  const edition = importEditionFilter(formId);
  return db.prepare(`SELECT i.* FROM payment_imports i WHERE ${edition.sql} ORDER BY i.id DESC LIMIT ?`).all(...edition.args, limit);
}

export function markImportReverted(id) {
  tx(() => db.prepare('UPDATE payment_imports SET reverted_at = ? WHERE id = ?').run(nowLocal(), Number(id)));
}

/** @returns {Record<string, string[][]>} import id -> fingerprints of its rows left out because another edition counts them */
export function getSkippedRows() {
  return kvGet(SKIPPED_ROWS_KEY, {}) || {};
}

/** Remembers the rows left out of an import; an empty list forgets them. */
export function saveSkippedRows(importId, rows) {
  tx(() => {
    const all = getSkippedRows();
    if (rows.length) all[importId] = rows;
    else if (all[importId]) delete all[importId];
    else return;
    kvSet(SKIPPED_ROWS_KEY, all);
  });
}

/** Max statement_date of non-reverted imports ('' if none), optionally of one edition. */
export function getLastStatementDate(formId = null) {
  const edition = importEditionFilter(formId);
  return db.prepare(`SELECT MAX(i.statement_date) AS d FROM payment_imports i WHERE i.reverted_at = '' AND ${edition.sql}`).get(...edition.args)?.d || '';
}

export function getLastImportAt(formId = null) {
  const edition = importEditionFilter(formId);
  return db.prepare(`SELECT MAX(i.created_at) AS d FROM payment_imports i WHERE i.reverted_at = '' AND ${edition.sql}`).get(...edition.args)?.d || '';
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

// Payment `p` (import `i`, edition `f`) assigned to somebody deleted since; not when the whole edition is gone.
const HAS_DELETED = `(p.state = 'matched' AND (f.id IS NOT NULL OR i.form_id IS NULL) AND EXISTS (
  SELECT 1 FROM payment_allocations a WHERE a.payment_id = p.id AND a.registration_id NOT IN (SELECT id FROM registrations)))`;

/** Payments of non-reverted imports waiting for a decision; `edition_id` is null for shared imports. */
export function listUnresolvedPayments(formId = null) {
  const args = formId ? [Number(formId)] : [];
  return db.prepare(`
    SELECT p.*, f.id AS edition_id, ${HAS_DELETED} AS has_deleted FROM payments p JOIN payment_imports i ON i.id = p.import_id LEFT JOIN forms f ON f.id = i.form_id
    WHERE i.reverted_at = '' AND (p.state IN ('unmatched', 'duplicate') OR ${HAS_DELETED})${formId ? ` AND (i.form_id = ? OR ${SHARED_IMPORT})` : ''}
    ORDER BY p.id
  `).all(...args);
}

/** Edition the payment was imported into (null = none or deleted). */
export function getPaymentEditionId(paymentId) {
  return db.prepare(`
    SELECT f.id FROM payments p JOIN payment_imports i ON i.id = p.import_id JOIN forms f ON f.id = i.form_id WHERE p.id = ?
  `).get(Number(paymentId))?.id ?? null;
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

// One statement row may be stored once per edition: the first record keeps the plain fingerprint,
// the record of another edition gets the suffix "|f<formId>" (the column is UNIQUE).
const SAME_ROW = "(p.fingerprint = ? OR (p.fingerprint >= ? || '|f' AND p.fingerprint < ? || '|g'))";
const IS_COUNTED = `(i.reverted_at = '' AND p.state = 'matched' AND EXISTS (
  SELECT 1 FROM payment_allocations a JOIN registrations r ON r.id = a.registration_id WHERE a.payment_id = p.id))`;
const sameRowArgs = (fingerprint) => {
  const base = String(fingerprint).replace(/\|f\d+$/, '');
  return [base, base, base];
};

/** Fingerprint for storing the row in the edition next to its records in other editions. */
export function editionFingerprint(fingerprint, formId) {
  return `${fingerprint}|f${Number(formId)}`;
}

/**
 * Stored records of one statement row, seen from the given edition.
 * `own` = the edition already works with it, `counted` = it pays for an existing registration.
 * @returns {Array<{ state: string, amount: number, currency: string, own: number, counted: number, edition_title: string|null }>}
 */
export function listRowRecords(fingerprint, formId) {
  return db.prepare(`
    SELECT p.state, p.amount, p.currency, f.title AS edition_title, ${IS_COUNTED} AS counted,
      (i.form_id IS NULL OR i.form_id = ? OR (f.id IS NULL AND p.state <> 'matched') OR ${HAS_REGISTRATION_IN_EDITION}) AS own
    FROM payments p JOIN payment_imports i ON i.id = p.import_id LEFT JOIN forms f ON f.id = i.form_id
    WHERE ${SAME_ROW}
  `).all(Number(formId), Number(formId), ...sameRowArgs(fingerprint));
}

/** Another record of the same statement row that already pays for somebody. */
export function findCountedRecord(payment) {
  return db.prepare(`
    SELECT p.id, f.title AS edition_title
    FROM payments p JOIN payment_imports i ON i.id = p.import_id LEFT JOIN forms f ON f.id = i.form_id
    WHERE ${SAME_ROW} AND p.id <> ? AND ${IS_COUNTED} LIMIT 1
  `).get(...sameRowArgs(payment.fingerprint), payment.id);
}

/** Payments counted for any of the existing registrations, the latest assigned last. */
export function listCountedPaymentsOf(registrationIds) {
  return db.prepare(`
    SELECT p.*, MAX(own.id) AS last_allocation_id
    FROM payments p JOIN payment_imports i ON i.id = p.import_id JOIN payment_allocations own ON own.payment_id = p.id
    WHERE own.registration_id IN (SELECT value FROM json_each(?)) AND ${IS_COUNTED}
    GROUP BY p.id ORDER BY last_allocation_id
  `).all(JSON.stringify(registrationIds));
}

/**
 * Same payer + amount in another non-reverted import (possible duplicate). A payment of another
 * edition counts only with the same booking date: another date means another real payment.
 */
export function findOtherImportPayment({ payerKey, amount, bookingDate, fingerprint }, formId) {
  const edition = paymentEditionFilter(formId);
  return db.prepare(`
    SELECT p.* FROM payments p JOIN payment_imports i ON i.id = p.import_id
    WHERE i.reverted_at = '' AND p.payer_key = ? AND p.payer_key <> '' AND p.state <> 'ignored' AND ABS(p.amount - ?) < 0.005
      AND NOT ${SAME_ROW} AND (${edition.sql} OR p.booking_date IN (?, '') OR ? = '') LIMIT 1
  `).get(payerKey, amount, ...sameRowArgs(fingerprint), ...edition.args, bookingDate, bookingDate);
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

/** Registration ids that have any allocation, an auto-set or the default status (optionally filtered by formId). */
export function listRegistrationIdsForRecheck(formId = null) {
  const n = Number(formId);
  if (Number.isInteger(n) && n > 0) {
    return db.prepare(`
      SELECT id FROM registrations
      WHERE form_id = ? AND (payment_status_auto = 1 OR payment_status = 'Čeká na platbu' OR id IN (SELECT registration_id FROM payment_allocations))
    `).all(n).map((r) => r.id);
  }
  return db.prepare(`
    SELECT id FROM registrations WHERE payment_status_auto = 1 OR payment_status = 'Čeká na platbu'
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

/** @returns {Map<string, number[]>} payer_key -> registration ids of the LATEST manual payment of that payer in the edition */
export function getAliasMap(formId) {
  const edition = paymentEditionFilter(formId);
  const rows = db.prepare(`
    SELECT p.id, p.payer_key FROM payments p JOIN payment_imports i ON i.id = p.import_id
    WHERE p.method = 'manual' AND p.state = 'matched' AND i.reverted_at = '' AND p.payer_key <> '' AND ${edition.sql}
      AND NOT EXISTS (SELECT 1 FROM payment_allocations a JOIN registrations r ON r.id = a.registration_id WHERE a.payment_id = p.id AND r.form_id <> ?)
    ORDER BY p.id
  `).all(...edition.args, Number(formId));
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
