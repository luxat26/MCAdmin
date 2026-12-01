// =============================================================================
//  Layer 1 Data Repository: Users (správa uživatelů a jejich oprávnění)
// =============================================================================

import { db, tx } from '../../db.js';

/**
 * Vrátí všechny uživatele (čekající na schválení první, pak aktivní, pak ostatní).
 * @returns {object[]} Surové DB řádky (pro publicUser() ve vyšší vrstvě)
 */
export function listUsers() {
  return db.prepare("SELECT * FROM users ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, email").all();
}

/**
 * @param {number} id
 * @returns {object|undefined} Surový DB řádek uživatele
 */
export function getUserById(id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

/**
 * Přepíše roli, stav a všechna oprávnění uživatele.
 * @param {number} id
 * @param {object} next Hodnoty sloupců (`role`, `status`, `columns` jako JSON, `access_*`, `can_*`)
 */
export function updateUserPermissions(id, next) {
  tx(() => {
    db.prepare(`
      UPDATE users SET
        role = ?, status = ?, columns = ?,
        access_admin = ?, access_databases = ?, access_studio = ?, access_kiosk = ?,
        can_manage_databases = ?, can_manage_studio = ?, can_edit_kiosk = ?,
        can_export = ?, can_edit = ?, can_delete = ?,
        can_create = ?, can_sync = ?, can_backups = ?, can_audit = ?, can_stats = ?, can_email = ?, can_live_mail = ?, can_service = ?,
        can_catalogs = ?, can_payments = ?
      WHERE id = ?
    `).run(
      next.role, next.status, next.columns,
      next.access_admin, next.access_databases, next.access_studio, next.access_kiosk,
      next.can_manage_databases, next.can_manage_studio, next.can_edit_kiosk,
      next.can_export, next.can_edit, next.can_delete,
      next.can_create, next.can_sync, next.can_backups, next.can_audit, next.can_stats, next.can_email, next.can_live_mail, next.can_service,
      next.can_catalogs ?? 0, next.can_payments ?? 0,
      id
    );
  });
}

/**
 * Schválí uživatele (status = 'active') a nastaví mu roli a oprávnění.
 * @param {number} id
 * @param {object} grant Stejný tvar jako u updateUserPermissions, bez `status`
 */
export function approveUser(id, grant) {
  tx(() => {
    db.prepare(`
      UPDATE users SET
        status = 'active', role = ?, columns = ?,
        access_admin = ?, access_databases = ?, access_studio = ?, access_kiosk = ?,
        can_manage_databases = ?, can_manage_studio = ?, can_edit_kiosk = ?,
        can_export = ?, can_edit = ?, can_delete = ?,
        can_create = ?, can_sync = ?, can_backups = ?, can_audit = ?, can_stats = ?, can_email = ?, can_live_mail = ?, can_service = ?,
        can_catalogs = ?, can_payments = ?
      WHERE id = ?
    `).run(
      grant.role, grant.columns,
      grant.access_admin, grant.access_databases, grant.access_studio, grant.access_kiosk,
      grant.can_manage_databases, grant.can_manage_studio, grant.can_edit_kiosk,
      grant.can_export, grant.can_edit, grant.can_delete,
      grant.can_create, grant.can_sync, grant.can_backups, grant.can_audit, grant.can_stats, grant.can_email, grant.can_live_mail, grant.can_service,
      grant.can_catalogs ?? 0, grant.can_payments ?? 0,
      id
    );
  });
}

/**
 * Smaže uživatele (sessions a audit řeší volající ve stejném tx()).
 * @param {number} id
 */
export function deleteUserById(id) {
  tx(() => {
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
  });
}
