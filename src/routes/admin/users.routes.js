import express from 'express';
import { tx, audit } from '../../db.js';
import { COLUMNS, COLUMN_KEYS } from '../../fields.js';
import { publicUser, actorOf, destroyUserSessions, isRootOwner, permissions } from '../../auth.js';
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
    return 'Pouze hlavní vlastník systému (Root Owner) smí přidělovat roli superadmina nebo spravovat účty superadminů.';
  }
  if (!actorPerms.superadmin && (targetUser.role === 'superadmin' || requestedRole === 'superadmin')) {
    return 'Pouze hlavní vlastník systému smí spravovat účty superadminů.';
  }
  return null;
}

/** Efektivní oprávnění řádku uživatele (jako aktivní účet), aby šlo porovnat stav před a po úpravě. */
const effectivePerms = (row) => permissions({ ...row, status: 'active' });

/**
 * Ne-superadmin smí nově přidělit jen oprávnění a sloupce, které sám má (ochrana proti eskalaci práv).
 * Neaktivní účet nemá žádná práva, takže aktivace je přidělením všech, i těch už uložených (#347).
 */
function findUngrantablePermissions(actorPerms, before, next) {
  if (actorPerms.superadmin) return [];
  const was = next.status === 'active' ? permissions(before) : effectivePerms(before);
  const will = effectivePerms({ ...before, ...next });
  const missing = Object.keys(will).filter((k) => k !== 'columns' && will[k] === true && !was[k] && !actorPerms[k]);
  for (const col of will.columns) {
    if (!was.columns.includes(col) && !actorPerms.columns.includes(col)) missing.push(col);
  }
  return missing;
}

function permissionsChanged(before, next) {
  const was = effectivePerms(before);
  const will = effectivePerms({ ...before, ...next });
  return Object.keys(will).some((k) => String(will[k]) !== String(was[k]));
}

function parseColumns(json) {
  try {
    const columns = JSON.parse(json);
    return Array.isArray(columns) ? columns : [];
  } catch {
    return [];
  }
}

/** Klíče, které smí tělo úpravy a schválení obsahovat; neznámé se odmítnou, aby se právo tiše neztratilo. */
const BODY_KEYS = new Set([
  'role', 'status', 'columns',
  'accessAdmin', 'accessDatabases', 'accessStudio', 'accessKiosk',
  'canManageDatabases', 'canManageStudio', 'canEditKiosk',
  'canExport', 'canEdit', 'canDelete', 'canCreate', 'canStats', 'canEmail', 'canLiveMail', 'canPayments', 'canPrint',
  'canService', 'canSync', 'canBackups', 'canAudit', 'canCatalogs',
]);
const PATCH_BODY_KEYS = new Set([...BODY_KEYS, 'addColumns', 'removeColumns']);

/** @returns {string|null} Chyba, pokud tělo obsahuje neznámé právo, nebo přidává neznámý sloupec. */
function getUnknownKeyError(body, allowedKeys, storedColumns = []) {
  const key = Object.keys(body).find((k) => !allowedKeys.has(k));
  if (key) return `Neznámé oprávnění: ${key}.`;
  const requested = [body.columns, body.addColumns].filter(Array.isArray).flat();
  const column = requested.find((k) => !COLUMN_KEYS.includes(k) && !storedColumns.includes(k));
  return column === undefined ? null : `Neznámý sloupec: ${column}.`;
}

/** Nový seznam sloupců: `columns` ho nahradí, `addColumns` / `removeColumns` upraví. Uložené klíče, které systém nezná, zůstanou. */
function nextColumns(body, stored) {
  if (Array.isArray(body.columns)) {
    return [...new Set([...body.columns, ...stored.filter((k) => !COLUMN_KEYS.includes(k))])];
  }
  const add = Array.isArray(body.addColumns) ? body.addColumns : [];
  const remove = Array.isArray(body.removeColumns) ? body.removeColumns : [];
  if (!add.length && !remove.length) return stored;
  return [...new Set([...stored, ...add])].filter((k) => !remove.includes(k));
}

/** Čtení, kontrola i zápis běží v jedné transakci; `mutate` vrací `{ status, error }`, nebo řádek uživatele. */
const mutationHandler = (mutate) => (req, res) => {
  const { error, status, user } = tx(() => mutate(req));
  if (error) return res.status(status).json({ error });
  res.json(publicUser(user));
};

usersRouter.get('/', (_req, res) => {
  res.json(listUsers().map(publicUser));
});

usersRouter.patch('/:id', mutationHandler((req) => {
  const id = Number(req.params.id);
  const u = getUserById(id);
  if (!u) return { status: 404, error: 'Uživatel nenalezen.' };
  const b = req.body ?? {};
  const deniedReason = getUserMutationDenialReason(req.user, req.perms, u, b.role);
  if (deniedReason) return { status: 403, error: deniedReason };
  const self = id === req.user.id;
  const role = ['admin', 'superadmin'].includes(b.role) ? b.role : u.role;
  const status = ['pending', 'active', 'disabled'].includes(b.status) ? b.status : u.status;
  if (self && (role !== u.role || status !== u.status)) return { status: 400, error: 'Vlastní roli ani stav nelze měnit.' };
  const storedColumns = parseColumns(u.columns);
  const unknownKeyError = getUnknownKeyError(b, PATCH_BODY_KEYS, storedColumns);
  if (unknownKeyError) return { status: 400, error: unknownKeyError };
  const columns = nextColumns(b, storedColumns);
  const nextService = b.canService === undefined ? (u.can_service || 0) : (b.canService ? 1 : 0);
  const serviceChanged = nextService !== (u.can_service || 0);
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
    can_sync: b.canSync !== undefined ? (b.canSync ? 1 : 0) : (serviceChanged ? nextService : (u.can_sync || 0)),
    can_backups: b.canBackups !== undefined ? (b.canBackups ? 1 : 0) : (serviceChanged ? nextService : (u.can_backups || 0)),
    can_audit: b.canAudit !== undefined ? (b.canAudit ? 1 : 0) : (serviceChanged ? nextService : (u.can_audit || 0)),
    can_stats: b.canStats === undefined ? (u.can_stats || 0) : (b.canStats ? 1 : 0),
    can_email: b.canEmail === undefined ? (u.can_email || 0) : (b.canEmail ? 1 : 0),
    can_live_mail: b.canLiveMail === undefined ? (u.can_live_mail || 0) : (b.canLiveMail ? 1 : 0),
    can_service: nextService,
    can_catalogs: b.canCatalogs === undefined ? (u.can_catalogs || 0) : (b.canCatalogs ? 1 : 0),
    can_payments: b.canPayments === undefined ? (u.can_payments || 0) : (b.canPayments ? 1 : 0),
    can_print: b.canPrint === undefined ? (u.can_print || 0) : (b.canPrint ? 1 : 0),
  };
  if (self && !req.perms.superadmin && permissionsChanged(u, next)) {
    return { status: 403, error: 'Vlastní oprávnění může měnit jen superadmin.' };
  }
  const ungrantable = findUngrantablePermissions(req.perms, u, next);
  if (ungrantable.length) {
    return { status: 403, error: `Nemůžete přidělit oprávnění, která sami nemáte: ${ungrantable.join(', ')}.` };
  }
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
  return { user: getUserById(id) };
}));

usersRouter.post('/:id/approve', mutationHandler((req) => {
  const id = Number(req.params.id);
  const u = getUserById(id);
  if (!u) return { status: 404, error: 'Uživatel nenalezen.' };
  const b = req.body ?? {};
  const deniedReason = getUserMutationDenialReason(req.user, req.perms, u, b.role);
  if (deniedReason) return { status: 403, error: deniedReason };
  if (id === req.user.id) return { status: 400, error: 'Vlastní účet nelze schválit.' };
  const unknownKeyError = getUnknownKeyError(b, BODY_KEYS);
  if (unknownKeyError) return { status: 400, error: unknownKeyError };
  const role = ['admin', 'superadmin'].includes(b.role) ? b.role : 'admin';
  const columns = Array.isArray(b.columns)
    ? b.columns
    : COLUMNS.filter((c) => !c.sensitive).map((c) => c.key);
  const canService = b.canService ? 1 : 0;
  const grant = {
    role,
    status: 'active',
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
    can_print: b.canPrint ? 1 : 0,
  };
  const ungrantable = findUngrantablePermissions(req.perms, u, grant);
  if (ungrantable.length) {
    return { status: 403, error: `Nemůžete přidělit oprávnění, která sami nemáte: ${ungrantable.join(', ')}.` };
  }
  if (u.status !== 'pending') return { status: 400, error: 'Schválit lze jen uživatele, který čeká na schválení.' };
  approveUser(id, grant);
  audit({ actor: actorOf(req.user), action: 'user_approved', note: `Schválen uživatel ${u.email} (${role}, ${columns.length} sloupců)` });
  return { user: getUserById(id) };
}));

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
