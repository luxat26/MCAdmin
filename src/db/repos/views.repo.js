// =============================================================================
//  Layer 1 Data Repository: Saved Views (uložené pohledy uživatele)
// =============================================================================

import { db, tx } from '../../db.js';
import { nowLocal } from '../../validate.js';

/**
 * Vrátí uložené pohledy daného uživatele (config je již rozparsovaný).
 * @param {number} userId
 * @returns {{ id: number, name: string, config: object }[]}
 */
export function listViews(userId) {
  const views = db.prepare('SELECT id, name, config FROM saved_views WHERE user_id = ? ORDER BY name').all(userId);
  return views.map((v) => {
    let config = {};
    try {
      config = JSON.parse(v.config) || {};
    } catch {}
    return { ...v, config };
  });
}

/**
 * Vrátí ID vlastníka pohledu, nebo null, pokud pohled neexistuje.
 * @param {number} viewId
 * @returns {number | null}
 */
export function getViewOwnerId(viewId) {
  return db.prepare('SELECT user_id FROM saved_views WHERE id = ?').get(Number(viewId) || 0)?.user_id ?? null;
}

/**
 * Vytvoří pohled, nebo přepíše konfiguraci existujícího pohledu stejného jména.
 * @param {number} userId
 * @param {string} name
 * @param {object} cfg
 * @returns {number} ID pohledu
 */
export function saveView(userId, name, cfg) {
  return tx(() => {
    const existing = db.prepare('SELECT id FROM saved_views WHERE user_id = ? AND name = ?').get(userId, name);
    if (existing) {
      db.prepare('UPDATE saved_views SET config = ? WHERE id = ?').run(JSON.stringify(cfg), existing.id);
      return existing.id;
    }
    const info = db.prepare('INSERT INTO saved_views (user_id, name, config, created_at) VALUES (?, ?, ?, ?)').run(userId, name, JSON.stringify(cfg), nowLocal());
    return Number(info.lastInsertRowid);
  });
}

/**
 * Smaže pohled daného uživatele.
 * @param {number} id
 * @param {number} userId
 * @returns {boolean} true, pokud pohled patřil uživateli a byl smazán
 */
export function deleteView(id, userId) {
  return tx(() => db.prepare('DELETE FROM saved_views WHERE id = ? AND user_id = ?').run(id, userId).changes > 0);
}
