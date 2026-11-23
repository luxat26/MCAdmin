// =============================================================================
//  Layer 1 Data Repository: Sync Issues (chyby synchronizace s Google Sheets)
// =============================================================================

import { db, tx } from '../../db.js';

/**
 * Vrátí posledních 500 chyb synchronizace.
 * @param {boolean} resolved true = vyřešené, false = otevřené
 */
export function listSyncIssues(resolved) {
  return db.prepare('SELECT * FROM sync_issues WHERE resolved = ? ORDER BY id DESC LIMIT 500').all(resolved ? 1 : 0);
}

/** @param {number} id */
export function resolveSyncIssue(id) {
  tx(() => {
    db.prepare('UPDATE sync_issues SET resolved = 1 WHERE id = ?').run(id);
  });
}

export function resolveAllSyncIssues() {
  tx(() => {
    db.prepare('UPDATE sync_issues SET resolved = 1 WHERE resolved = 0').run();
  });
}
