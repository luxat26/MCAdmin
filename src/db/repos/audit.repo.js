// =============================================================================
//  Layer 1 Data Repository: Audit Log Queries & Mutations (ADR-001, ADR-004)
// =============================================================================

import { db, tx } from '../../db.js';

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
 * Deletes a single entry from audit_log inside tx().
 * @param {number} id
 * @returns {boolean} true if a row was deleted
 */
export function deleteAuditEntry(id) {
  const info = tx(() => db.prepare('DELETE FROM audit_log WHERE id = ?').run(Number(id)));
  return info.changes > 0;
}

/**
 * Clears all entries from audit_log inside tx().
 */
export function clearAllAuditLogs() {
  tx(() => db.prepare('DELETE FROM audit_log').run());
}
