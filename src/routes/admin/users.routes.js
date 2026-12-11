import express from 'express';
import { tx, audit } from '../../db.js';
import { COLUMN_KEYS } from '../../fields.js';
import { publicUser, actorOf, destroyUserSessions, isRootOwner } from '../../auth.js';
import { listUsers, getUserById, updateUserPermissions, approveUser, deleteUserById } from '../../db/repos/users.repo.js';
import { requirePermission } from './middleware.js';

// ======================================================= SERVIS: USERS ====
export const usersRouter = express.Router();
usersRouter.use(requirePermission('canService', 'Přístup ke správě uživatelů vyžaduje servisní oprávnění.'));

function getUserMutationDenialReason(actorUser, actorPerms, targetUser, requestedRole) {
  if (isRootOwner(targetUser)) {
    return 'Hlavní vlastník systému (Root Owner) je chráněný a nelze jej upravovat ani smazat.';
  }
  const actorIsRoot = isRootOwner(actorUser);
  if (!actorIsRoot && (targetUser.role === 'superadmin' || requestedRole === 'superadmin')) {
    return 'Pouze hlavní vlastník systému (tomasekluksik@gmail.com) smí přidělovat roli superadmina nebo spravovat účty superadminů.';
  }
  if (!actorPerms.superadmin && (targetUser.role === 'superadmin' || requestedRole === 'superadmin')) {
    return 'Pouze hlavní vlastník systému smí spravovat účty superadminů.';
  }
  return null;
}

const toPermKey = (dbKey) => dbKey.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
const flagOn = (row, key) => (key.startsWith('access_') ? Number(row[key] ?? 1) : Number(row[key] || 0));
const parseColumns = (json) => { try { return JSON.parse(json || '[]'); } catch { return []; } };

/** Ne-superadmin smí nově přidělit jen příznaky a sloupce, které sám má (ochrana proti eskalaci práv). */
function findUngrantablePermissions(actorPerms, before, next) {
  if (actorPerms.superadmin) return [];
  const missing = [];
  for (const key of Object.keys(next)) {
    if (key === 'role' || key === 'status' || key === 'columns') continue;
    if (flagOn(next, key) && !flagOn(before, key) && !actorPerms[toPermKey(key)]) missing.push(toPermKey(key));
  }
  const had = new Set(parseColumns(before.columns));
  for (const col of parseColumns(next.columns)) {
    if (!had.has(col) && !actorPerms.columns.includes(col)) missing.push(col);
  }
  return missing;
}

function permissionsChanged(before, next) {
  const flagDiff = Object.keys(next).some((k) => k !== 'role' && k !== 'status' && k !== 'columns' && flagOn(next, k) !== flagOn(before, k));
  const a = parseColumns(before.columns).slice().sort().join(',');
  const b = parseColumns(next.columns).slice().sort().join(',');
  return flagDiff || a !== b;
}

usersRouter.get('/', (_req, res) => {
  res.json(listUsers().map(publicUser));
});

usersRouter.patch('/:id', (req, res) => {
  const id = Number(req.params.id);
  const u = getUserById(id);
  if (!u) return res.status(404).json({ error: 'Uživatel nenalezen.' });
  const b = req.body ?? {};
  const deniedReason = getUserMutationDenialReason(req.user, req.perms, u, b.role);
  if (deniedReason) return res.status(403).json({ error: deniedReason });
  const self = id === req.user.id;
  const role = ['admin', 'superadmin'].includes(b.role) ? b.role : u.role;
  const status = ['pending', 'active', 'disabled'].includes(b.status) ? b.status : u.status;
  if (self && (role !== u.role || status !== u.status)) return res.status(400).json({ error: 'Vlastní roli ani stav nelze měnit.' });
  const columns = Array.isArray(b.columns) ? b.columns.filter((k) => COLUMN_KEYS.includes(k)) : JSON.parse(u.columns);
  const nextService = b.canService === undefined ? (u.can_service || 0) : (b.canService ? 1 : 0);
  const next = {
    role,
    status,
    columns: JSON.stringify(columns),
    access_admin: b.accessAdmin === undefined ? (u.access_admin ?? 1) : (b.accessAdmin ? 1 : 0),
    access_databases: b.accessDatabases === undefined ? (u.access_databases ?? 1) : (b.accessDatabases ? 1 : 0),
    access_studio: b.accessStudio === undefined ? (u.access_studio ?? 1) : (b.accessStudio ? 1 : 0),
    access_kiosk: b.accessKiosk === undefined ? (u.access_kiosk ?? 1) : (b.accessKiosk ? 1 : 0),
    can_manage_databases: b.canManageDatabases === undefined ? (u.can_manage_databases ?? 0) : (b.canManageDatabases ? 1 : 0),
    can_manage_studio: b.canManageStudio === undefined ? (u.can_manage_studio ?? 0) : (b.canManageStudio ? 1 : 0),
    can_edit_kiosk: b.canEditKiosk === undefined ? (u.can_edit_kiosk ?? 0) : (b.canEditKiosk ? 1 : 0),
    can_export: b.canExport === undefined ? u.can_export : b.canExport ? 1 : 0,
    can_edit: b.canEdit === undefined ? u.can_edit : b.canEdit ? 1 : 0,
    can_delete: b.canDelete === undefined ? u.can_delete : b.canDelete ? 1 : 0,
    can_create: b.canCreate === undefined ? (u.can_create || 0) : b.canCreate ? 1 : 0,
    can_sync: b.canSync !== undefined ? (b.canSync ? 1 : 0) : (b.canService !== undefined ? nextService : (u.can_sync || 0)),
    can_backups: b.canBackups !== undefined ? (b.canBackups ? 1 : 0) : (b.canService !== undefined ? nextService : (u.can_backups || 0)),
    can_audit: b.canAudit !== undefined ? (b.canAudit ? 1 : 0) : (b.canService !== undefined ? nextService : (u.can_audit || 0)),
    can_stats: b.canStats === undefined ? (u.can_stats || 0) : (b.canStats ? 1 : 0),
    can_email: b.canEmail === undefined ? (u.can_email || 0) : (b.canEmail ? 1 : 0),
    can_live_mail: b.canLiveMail === undefined ? (u.can_live_mail || 0) : (b.canLiveMail ? 1 : 0),
    can_service: nextService,
    can_catalogs: b.canCatalogs === undefined ? (u.can_catalogs || 0) : (b.canCatalogs ? 1 : 0),
    can_payments: b.canPayments === undefined ? (u.can_payments || 0) : (b.canPayments ? 1 : 0),
  };
  if (self && !req.perms.superadmin && permissionsChanged(u, next)) {
    return res.status(403).json({ error: 'Vlastní oprávnění může měnit jen superadmin.' });
  }
  const ungrantable = findUngrantablePermissions(req.perms, u, next);
  if (ungrantable.length) {
    return res.status(403).json({ error: `Nemůžete přidělit oprávnění, která sami nemáte: ${ungrantable.join(', ')}.` });
  }
  tx(() => {
    updateUserPermissions(id, next);
    if (status !== 'active') destroyUserSessions(id);
    const changes = Object.keys(next).filter((k) => String(next[k]) !== String(u[k]));
    if (changes.length) {
      audit({
        actor: actorOf(req.user),
        action: 'user_permissions',
        note: `${u.email}: ` + changes.map((k) => `${k}: ${u[k]} → ${next[k]}`).join('; '),
      });
    }
  });
  res.json(publicUser(getUserById(id)));
});

usersRouter.post('/:id/approve', (req, res) => {
  const id = Number(req.params.id);
  const u = getUserById(id);
  if (!u) return res.status(404).json({ error: 'Uživatel nenalezen.' });
  const b = req.body ?? {};
  const deniedReason = getUserMutationDenialReason(req.user, req.perms, u, b.role);
  if (deniedReason) return res.status(403).json({ error: deniedReason });
  const role = ['admin', 'superadmin'].includes(b.role) ? b.role : 'admin';
  const columns = Array.isArray(b.columns) && b.columns.length
    ? b.columns.filter((k) => COLUMN_KEYS.includes(k))
    : [...COLUMN_KEYS];
  const canService = b.canService ? 1 : 0;
  const grant = {
    role,
    columns: JSON.stringify(columns),
    access_admin: b.accessAdmin !== undefined ? (b.accessAdmin ? 1 : 0) : 1,
    access_databases: b.accessDatabases !== undefined ? (b.accessDatabases ? 1 : 0) : 1,
    access_studio: b.accessStudio !== undefined ? (b.accessStudio ? 1 : 0) : 1,
    access_kiosk: b.accessKiosk !== undefined ? (b.accessKiosk ? 1 : 0) : 1,
    can_manage_databases: b.canManageDatabases ? 1 : 0,
    can_manage_studio: b.canManageStudio ? 1 : 0,
    can_edit_kiosk: b.canEditKiosk ? 1 : 0,
    can_export: b.canExport !== undefined ? (b.canExport ? 1 : 0) : 1,
    can_edit: b.canEdit !== undefined ? (b.canEdit ? 1 : 0) : 1,
    can_delete: b.canDelete ? 1 : 0,
    can_create: b.canCreate !== undefined ? (b.canCreate ? 1 : 0) : 1,
    can_sync: b.canSync !== undefined ? (b.canSync ? 1 : 0) : canService,
    can_backups: b.canBackups !== undefined ? (b.canBackups ? 1 : 0) : canService,
    can_audit: b.canAudit !== undefined ? (b.canAudit ? 1 : 0) : canService,
    can_stats: b.canStats ? 1 : 0,
    can_email: b.canEmail ? 1 : 0,
    can_live_mail: b.canLiveMail ? 1 : 0,
    can_service: canService,
    can_catalogs: b.canCatalogs ? 1 : 0,
    can_payments: b.canPayments ? 1 : 0,
  };
  const ungrantable = findUngrantablePermissions(req.perms, u, grant);
  if (ungrantable.length) {
    return res.status(403).json({ error: `Nemůžete přidělit oprávnění, která sami nemáte: ${ungrantable.join(', ')}.` });
  }

  tx(() => {
    approveUser(id, grant);
    audit({ actor: actorOf(req.user), action: 'user_approved', note: `Schválen uživatel ${u.email} (${role}, ${columns.length} sloupců)` });
  });
  res.json(publicUser(getUserById(id)));
});

usersRouter.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  const u = getUserById(id);
  if (!u) return res.status(404).json({ error: 'Uživatel nenalezen.' });
  const deniedReason = getUserMutationDenialReason(req.user, req.perms, u, null);
  if (deniedReason) return res.status(403).json({ error: deniedReason });
  if (id === req.user.id) return res.status(400).json({ error: 'Nelze smazat vlastní účet.' });
  tx(() => {
    deleteUserById(id);
    destroyUserSessions(id);
    audit({ actor: actorOf(req.user), action: 'user_deleted', note: `Smazán účet ${u.email}` });
  });
  res.json({ ok: true });
});
