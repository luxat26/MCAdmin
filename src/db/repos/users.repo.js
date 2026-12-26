// =============================================================================
//  Layer 1 Data Repository: Users (správa uživatelů a jejich oprávnění)
// =============================================================================

import { db, tx, audit } from '../../db.js';
import { nowLocal } from '../../validate.js';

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
        can_catalogs = ?, can_payments = ?, can_print = ?
      WHERE id = ?
    `).run(
      next.role, next.status, next.columns,
      next.access_admin, next.access_databases, next.access_studio, next.access_kiosk,
      next.can_manage_databases, next.can_manage_studio, next.can_edit_kiosk,
      next.can_export, next.can_edit, next.can_delete,
      next.can_create, next.can_sync, next.can_backups, next.can_audit, next.can_stats, next.can_email, next.can_live_mail, next.can_service,
      next.can_catalogs ?? 0, next.can_payments ?? 0, next.can_print ?? 0,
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
        can_catalogs = ?, can_payments = ?, can_print = ?
      WHERE id = ?
    `).run(
      grant.role, grant.columns,
      grant.access_admin, grant.access_databases, grant.access_studio, grant.access_kiosk,
      grant.can_manage_databases, grant.can_manage_studio, grant.can_edit_kiosk,
      grant.can_export, grant.can_edit, grant.can_delete,
      grant.can_create, grant.can_sync, grant.can_backups, grant.can_audit, grant.can_stats, grant.can_email, grant.can_live_mail, grant.can_service,
      grant.can_catalogs ?? 0, grant.can_payments ?? 0, grant.can_print ?? 0,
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

/**
 * Vyhledá uživatele podle e-mailu (case-insensitive / trimmed).
 * @param {string} email
 * @returns {object|undefined}
 */
export function findUserByEmail(email) {
  const clean = String(email ?? '').trim().toLowerCase();
  return clean ? db.prepare('SELECT * FROM users WHERE email = ?').get(clean) : undefined;
}

/**
 * Vyhledá uživatele podle ID nebo e-mailu (pro dev-login / přepnutí role).
 * @param {{ userId?: number|string, email?: string }} [options={}]
 * @returns {object|null}
 */
export function findUserByIdOrEmail({ userId, email } = {}) {
  if (userId) return getUserById(Number(userId)) || null;
  if (email) return findUserByEmail(email) || null;
  return null;
}

/**
 * Vrátí přehled uživatelů pro vývojářský rychlý výběr účtu.
 * @returns {object[]}
 */
export function listDevUsers() {
  return db.prepare('SELECT id, email, name, role, status, is_test FROM users ORDER BY is_test DESC, id').all();
}

/**
 * Najde aktivního/existujícího uživatele podle SHA-256 hashe platné session.
 * @param {string} tokenHash
 * @param {number} [nowMs=Date.now()]
 * @returns {object|null}
 */
export function findUserBySessionTokenHash(tokenHash, nowMs = Date.now()) {
  if (!tokenHash) return null;
  return db
    .prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?')
    .get(tokenHash, nowMs) || null;
}

/**
 * Uloží novou session a aktualizuje `last_login_at` uživatele uvnitř jedné tx().
 * @param {{ tokenHash: string, userId: number, expiresAt: number, loginAt?: string }} [options={}]
 */
export function createUserSession({ tokenHash, userId, expiresAt, loginAt = nowLocal() } = {}) {
  tx(() => {
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
      tokenHash,
      userId,
      expiresAt
    );
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(loginAt, userId);
  });
}

/**
 * Smaže jednu session podle SHA-256 hashe tokenu uvnitř tx().
 * @param {string} tokenHash
 */
export function deleteSessionByTokenHash(tokenHash) {
  if (!tokenHash) return;
  tx(() => {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  });
}

/**
 * Smaže všechny sessions daného uživatele uvnitř tx().
 * @param {number} userId
 */
export function deleteUserSessions(userId) {
  tx(() => {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  });
}

/**
 * Smaže všechny vypršelé sessions (`expires_at <= nowMs`) uvnitř tx().
 * @param {number} [nowMs=Date.now()]
 * @returns {number} Počet smazaných řádků
 */
export function pruneExpiredSessions(nowMs = Date.now()) {
  const info = tx(() => db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowMs));
  return Number(info.changes || 0);
}

/**
 * Vytvoří nebo aktualizuje OAuth uživatele (jméno, avatar, případně superadmin roli) v tx().
 * @param {{ email: string, name?: string, picture?: string, isSuper?: boolean }} [options={}]
 * @returns {object} Surový DB řádek uživatele
 */
export function upsertOAuthUser({ email, name = '', picture = '', isSuper = false } = {}) {
  const cleanEmail = String(email ?? '').trim().toLowerCase();
  return tx(() => {
    let user = findUserByEmail(cleanEmail);
    if (!user) {
      db.prepare(
        'INSERT INTO users (email, name, picture, role, status, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(
        cleanEmail,
        name ?? '',
        picture ?? '',
        isSuper ? 'superadmin' : 'admin',
        isSuper ? 'active' : 'pending',
        nowLocal()
      );
      user = findUserByEmail(cleanEmail);
      audit({
        actor: 'Systém',
        action: 'user_signup',
        note: `Nový účet ${cleanEmail} (${isSuper ? 'superadmin z .env' : 'čeká na schválení'})`
      });
    } else {
      db.prepare('UPDATE users SET name = ?, picture = ? WHERE id = ?').run(
        name ?? user.name,
        picture ?? user.picture,
        user.id
      );
      if (isSuper && (user.role !== 'superadmin' || user.status !== 'active')) {
        db.prepare("UPDATE users SET role = 'superadmin', status = 'active' WHERE id = ?").run(user.id);
      }
      user = findUserByEmail(cleanEmail);
    }
    return user;
  });
}
