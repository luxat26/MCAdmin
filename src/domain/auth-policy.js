// =============================================================================
//  Layer 0 Domain: Auth Policy (RBAC oprávnění, cookies, dev-login guard)
// =============================================================================

import { config, googleLoginConfigured } from '../config.js';
import { COLUMN_KEYS } from '../fields.js';

/** E-mail nejvyššího vlastníka systému (superadmin^2 / Root Owner). */
export const ROOT_OWNER_EMAIL = 'tomasekluksik@gmail.com';

/**
 * Vrátí true, pokud je uživatel nejvyšší vlastník systému (superadmin^2 / Root Owner).
 * @param {{ email?: string } | null | undefined} user
 * @returns {boolean}
 */
export function isRootOwner(user) {
  return Boolean(user?.email && String(user.email).trim().toLowerCase() === ROOT_OWNER_EMAIL);
}

/**
 * Naparsuje hlavičku `Cookie` HTTP požadavku do mapy `{ jméno: hodnota }`.
 * @param {import('express').Request | { headers?: Record<string, string> }} req
 * @returns {Record<string, string>}
 */
export function parseCookies(req) {
  const out = {};
  for (const part of (req?.headers?.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/**
 * Spočítá efektivní oprávnění uživatele. Superadmin a Root Owner mají vše.
 * @param {object | null | undefined} user
 * @returns {object}
 */
export function permissions(user) {
  if (!user || user.status !== 'active') {
    return {
      columns: [],
      accessAdmin: false,
      accessDatabases: false,
      accessStudio: false,
      accessKiosk: false,
      canService: false,
      canManageUsers: false,
      canManageDatabases: false,
      canManageStudio: false,
      canEditKiosk: false,
      canExport: false,
      canEdit: false,
      canDelete: false,
      canCreate: false,
      canSync: false,
      canBackups: false,
      canAudit: false,
      canStats: false,
      canEmail: false,
      canLiveMail: false,
      canPayments: false,
      canPrint: false,
      canCatalogs: false,
      superadmin: false,
      isRootOwner: false
    };
  }
  const rootOwner = isRootOwner(user);
  if (user.role === 'superadmin' || rootOwner) {
    return {
      columns: [...COLUMN_KEYS],
      accessAdmin: true,
      accessDatabases: true,
      accessStudio: true,
      accessKiosk: true,
      canService: true,
      canManageUsers: true,
      canManageDatabases: true,
      canManageStudio: true,
      canEditKiosk: true,
      canExport: true,
      canEdit: true,
      canDelete: true,
      canCreate: true,
      canSync: true,
      canBackups: true,
      canAudit: true,
      canStats: true,
      canEmail: true,
      canLiveMail: true,
      canPayments: true,
      canPrint: true,
      canCatalogs: true,
      superadmin: true,
      isRootOwner: rootOwner
    };
  }
  let cols = [];
  try {
    cols = JSON.parse(user.columns);
  } catch {}
  const allowed = new Set(cols);
  return {
    columns: COLUMN_KEYS.filter((k) => allowed.has(k)), // pořadí podle konfigurace
    accessAdmin: user.access_admin === undefined ? true : !!user.access_admin,
    accessDatabases: user.access_databases === undefined ? true : !!user.access_databases,
    accessStudio: user.access_studio === undefined ? true : !!user.access_studio,
    accessKiosk: user.access_kiosk === undefined ? true : !!user.access_kiosk,
    canService: !!user.can_service,
    canManageUsers: !!user.can_service,
    canManageDatabases: user.can_manage_databases !== undefined
      ? !!user.can_manage_databases
      : Boolean(user.can_create || user.can_edit || user.can_delete),
    canManageStudio: user.can_manage_studio !== undefined
      ? !!user.can_manage_studio
      : Boolean(user.can_create || user.can_edit),
    canEditKiosk: user.can_edit_kiosk !== undefined ? !!user.can_edit_kiosk : !!user.can_edit,
    canExport: !!user.can_export,
    canEdit: !!user.can_edit,
    canDelete: !!user.can_delete,
    canCreate: !!user.can_create,
    canSync: Boolean(user.can_service || user.can_sync),
    canBackups: Boolean(user.can_service || user.can_backups),
    canAudit: Boolean(user.can_service || user.can_audit),
    canStats: !!user.can_stats,
    canEmail: !!user.can_email,
    canLiveMail: !!user.can_live_mail,
    canPayments: !!user.can_payments,
    canPrint: !!user.can_print,
    canCatalogs: !!user.can_catalogs,
    superadmin: false,
    isRootOwner: false,
  };
}

/**
 * Formátuje DB řádek uživatele pro bezpečné předání klientovi.
 * @param {object | null | undefined} u
 * @returns {object | null}
 */
export function publicUser(u) {
  if (!u) return null;
  const rootOwner = isRootOwner(u);
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    picture: u.picture,
    role: rootOwner ? 'superadmin' : u.role,
    status: u.status,
    isTest: !!u.is_test,
    isRootOwner: rootOwner,
    createdAt: u.created_at,
    lastLoginAt: u.last_login_at,
    permissions: permissions(u),
    rawColumns: (() => {
      try {
        return JSON.parse(u.columns);
      } catch {
        return [];
      }
    })(),
    accessAdmin: u.access_admin === undefined ? true : !!u.access_admin,
    accessDatabases: u.access_databases === undefined ? true : !!u.access_databases,
    accessStudio: u.access_studio === undefined ? true : !!u.access_studio,
    accessKiosk: u.access_kiosk === undefined ? true : !!u.access_kiosk,
    canManageUsers: !!u.can_service,
    canManageDatabases: u.can_manage_databases !== undefined
      ? !!u.can_manage_databases
      : Boolean(u.can_create || u.can_edit || u.can_delete),
    canManageStudio: u.can_manage_studio !== undefined
      ? !!u.can_manage_studio
      : Boolean(u.can_create || u.can_edit),
    canEditKiosk: u.can_edit_kiosk !== undefined ? !!u.can_edit_kiosk : !!u.can_edit,
    canExport: !!u.can_export,
    canEdit: !!u.can_edit,
    canDelete: !!u.can_delete,
    canCreate: !!u.can_create,
    canSync: !!u.can_sync,
    canBackups: !!u.can_backups,
    canAudit: !!u.can_audit,
    canStats: !!u.can_stats,
    canEmail: !!u.can_email,
    canLiveMail: !!u.can_live_mail,
    canPayments: !!u.can_payments,
    canPrint: !!u.can_print,
    canCatalogs: !!u.can_catalogs,
    canService: !!u.can_service,
  };
}

/**
 * Vrátí textovou identifikaci aktéra pro auditní log (`Jméno <email>`).
 * @param {{ name?: string, email: string }} user
 * @returns {string}
 */
export const actorOf = (user) => `${user.name || user.email} <${user.email}>`;

/** Hlavičky přidávané reverzními proxy a Cloudflare Tunnelem (blokují dev-login). */
export const PROXY_OR_TUNNEL_HEADERS = [
  'cf-connecting-ip',
  'cf-ray',
  'cf-visitor',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-real-ip',
  'forwarded',
];

/**
 * Ověří, zda je požadavek skutečně přímý lokální (localhost / 127.0.0.1 / ::1)
 * a nepřichází přes Cloudflare Tunnel, reverzní proxy ani z cizí domény.
 * @param {import('express').Request | object} req
 * @returns {boolean}
 */
export function isLocalRequest(req) {
  if (!req) return false;

  const headers = req.headers || {};

  // 1. Zakázané proxy a tunnel hlavičky (kontrolováno case-insensitive)
  for (const key of Object.keys(headers)) {
    if (PROXY_OR_TUNNEL_HEADERS.includes(key.toLowerCase())) {
      const val = headers[key];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        return false;
      }
    }
  }
  if (typeof req.get === 'function') {
    for (const h of PROXY_OR_TUNNEL_HEADERS) {
      const val = req.get(h);
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        return false;
      }
    }
  }

  // 2. Kontrola hlavičky Host: nesmí odkazovat na veřejnou/cizí doménu
  const rawHost = headers.host ?? (typeof req.get === 'function' ? req.get('host') : undefined);
  if (rawHost !== undefined && rawHost !== null && String(rawHost).trim() !== '') {
    const hostStr = String(rawHost).trim().toLowerCase();
    let hostname = hostStr;
    if (hostStr.startsWith('[')) {
      const closingBracket = hostStr.indexOf(']');
      if (closingBracket !== -1) {
        hostname = hostStr.slice(0, closingBracket + 1);
      }
    } else {
      hostname = hostStr.split(':')[0].trim();
    }
    const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
    if (!allowedHosts.has(hostname)) {
      return false;
    }
  }

  // 3. Kontrola socket remoteAddress (přímá lokální IP)
  const ip = (req.socket?.remoteAddress ?? req.connection?.remoteAddress ?? '').trim();
  const localIps = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
  if (!localIps.includes(ip) && !ip.endsWith('127.0.0.1')) {
    return false;
  }

  return true;
}

/**
 * Rozhodne, zda je pro daný požadavek povolen vývojářský login.
 * Dev login je povolen VÝHRADNĚ pro lokální požadavky (nikdy přes tunel či proxy).
 * @param {import('express').Request | object} req
 * @returns {boolean}
 */
export function devLoginEnabled(req) {
  if (!isLocalRequest(req)) return false;
  return Boolean(config.allowDevLogin || !googleLoginConfigured());
}
