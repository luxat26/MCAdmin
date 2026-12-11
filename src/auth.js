import crypto from 'node:crypto';
import express from 'express';
import { OAuth2Client } from 'google-auth-library';
import { config, googleLoginConfigured } from './config.js';
import { db, audit, getCurrentEditionFormId } from './db.js';
import { insertServiceLog } from './db/repos/service-log.repo.js';
import { saveDriveBackupTokens } from './services/drive-backup.service.js';
import { createDriveOAuthState, isDriveOAuthStateBoundTo } from './services/drive-oauth-state.js';
import { COLUMNS, COLUMN_KEYS, GROUPS } from './fields.js';
import { nowLocal } from './validate.js';

const SESSION_COOKIE = 'mc_sid';
const STATE_COOKIE = 'mc_oauth_state';
const SESSION_DAYS = 7;
const secureByConfig = config.baseUrl.startsWith('https://');

export const ROOT_OWNER_EMAIL = 'tomasekluksik@gmail.com';

/**
 * Vrátí true, pokud je uživatel nejvyšší vlastník systému (superadmin^2 / Root Owner).
 * @param {{ email?: string } | null | undefined} user
 * @returns {boolean}
 */
export function isRootOwner(user) {
  return Boolean(user?.email && String(user.email).trim().toLowerCase() === ROOT_OWNER_EMAIL);
}

function isSecureCookie(req) {
  if (secureByConfig) return true;
  const proto = String(req?.headers?.['x-forwarded-proto'] || req?.protocol || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

// ------------------------------------------------------------- cookies ----
export function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function setCookie(res, name, value, { maxAge, httpOnly = true, req = null } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'SameSite=Lax'];
  if (httpOnly) parts.push('HttpOnly');
  if (isSecureCookie(req)) parts.push('Secure');
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
  res.append('Set-Cookie', parts.join('; '));
}

function clearCookie(res, name, req = null) {
  const parts = [
    `${name}=`,
    'Path=/',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'Max-Age=0',
    'SameSite=Lax'
  ];
  if (isSecureCookie(req)) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ------------------------------------------------------------ sessions ----
function createSession(res, userId, req = null) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
    sha256(token),
    userId,
    Date.now() + SESSION_DAYS * 86400_000
  );
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(nowLocal(), userId);
  setCookie(res, SESSION_COOKIE, token, { maxAge: SESSION_DAYS * 86400, req });
}

export function destroyUserSessions(userId) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

/** Middleware: načte přihlášeného uživatele do req.user. */
export function loadUser(req, _res, next) {
  const token = parseCookies(req)[SESSION_COOKIE];
  req.user = null;
  if (token) {
    const row = db
      .prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?')
      .get(sha256(token), Date.now());
    if (row) req.user = row;
  }
  next();
}

// --------------------------------------------------------- oprávnění ----
/** Efektivní oprávnění uživatele. Superadmin má vše. */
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
    canCatalogs: !!user.can_catalogs,
    superadmin: false,
    isRootOwner: false,
  };
}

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
    canCatalogs: !!u.can_catalogs,
    canService: !!u.can_service,
  };
}

export function requireActive(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Nejste přihlášeni.' });
  if (req.user.status !== 'active') return res.status(403).json({ error: 'Účet zatím nemá přístup.' });
  req.perms = permissions(req.user);
  next();
}

export function requireSuperadmin(req, res, next) {
  if (!req.perms?.superadmin) return res.status(403).json({ error: 'Pouze pro superadmina.' });
  next();
}

/** Ochrana proti CSRF: mutující požadavky musí mít vlastní hlavičku (cizí web ji nepošle). */
export function requireAjax(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'fetch') return res.status(403).json({ error: 'Chybí X-Requested-With.' });
  next();
}

export const actorOf = (user) => `${user.name || user.email} <${user.email}>`;

// ------------------------------------------------------------ dev login ----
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
 *
 * @param {import('express').Request|object} req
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
 *
 * @param {import('express').Request|object} req
 * @returns {boolean}
 */
export function devLoginEnabled(req) {
  if (!isLocalRequest(req)) return false;
  return Boolean(config.allowDevLogin || !googleLoginConfigured());
}

// ---------------------------------------------------------------- router ----
export const authRouter = express.Router();

function getRequestBaseUrl(req) {
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return host ? `${proto}://${host}` : config.baseUrl;
}

authRouter.get('/auth/google', (req, res) => {
  if (!googleLoginConfigured()) {
    insertServiceLog({
      level: 'error',
      source: 'auth',
      method: req.method,
      path: req.originalUrl || '/auth/google',
      statusCode: 503,
      message: 'Google OAuth není nakonfigurován (chybí GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).',
      details: { baseUrl: getRequestBaseUrl(req) }
    });
    return res.status(503).send('Google přihlášení není nastaveno (chybí GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET v .env).');
  }
  const state = crypto.randomBytes(16).toString('hex');
  setCookie(res, STATE_COOKIE, state, { maxAge: 900, req });
  const redirectUri = `${getRequestBaseUrl(req)}/auth/google/callback`;
  const client = new OAuth2Client(config.googleClientId, config.googleClientSecret, redirectUri);
  res.redirect(client.generateAuthUrl({ scope: ['openid', 'email', 'profile'], state, prompt: 'select_account' }));
});

authRouter.get('/auth/google/drive-connect', (req, res) => {
  if (!req.user) {
    if (String(req.headers.accept || '').includes('text/html')) return res.redirect('/');
    return res.status(401).json({ error: 'Nejste přihlášeni.' });
  }
  const perms = permissions(req.user);
  if (!perms.canService && !perms.superadmin) {
    return res.status(403).json({ error: 'Nemáte servisní oprávnění k připojení Google Disku.' });
  }
  if (!googleLoginConfigured()) {
    insertServiceLog({
      level: 'error',
      source: 'auth',
      method: req.method,
      path: req.originalUrl || '/auth/google/drive-connect',
      statusCode: 503,
      actor: actorOf(req.user),
      message: 'Google Drive OAuth není nakonfigurován (chybí GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).'
    });
    return res.redirect('/service?tab=backups&drive_error=' + encodeURIComponent('Google OAuth není nakonfigurován v .env.'));
  }
  const state = createDriveOAuthState(parseCookies(req)[SESSION_COOKIE]);
  setCookie(res, STATE_COOKIE, state, { maxAge: 900, req });
  const redirectUri = `${getRequestBaseUrl(req)}/auth/google/callback`;
  const client = new OAuth2Client(config.googleClientId, config.googleClientSecret, redirectUri);
  res.redirect(
    client.generateAuthUrl({
      scope: ['openid', 'email', 'https://www.googleapis.com/auth/drive.file'],
      state,
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: true,
    })
  );
});

authRouter.get('/auth/google/callback', async (req, res) => {
  const redirectUri = `${getRequestBaseUrl(req)}/auth/google/callback`;
  const cookieState = parseCookies(req)[STATE_COOKIE];
  const isDriveFlow = String(cookieState || req.query.state || '').startsWith('drive:');
  const failRedirect = (errStr) => isDriveFlow
    ? `/service?tab=backups&drive_error=${encodeURIComponent(errStr)}`
    : `/?login_error=${encodeURIComponent(errStr)}`;

  try {
    clearCookie(res, STATE_COOKIE, req);
    if (req.query.error) {
      const oauthErr = String(req.query.error);
      insertServiceLog({
        level: 'warn',
        source: 'auth',
        method: req.method,
        path: '/auth/google/callback',
        statusCode: 400,
        message: `Google OAuth vrátil chybu: ${oauthErr}`,
        details: { error: oauthErr, description: req.query.error_description || '', redirectUri, isDriveFlow }
      });
      return res.redirect(failRedirect(oauthErr));
    }
    if (!cookieState || cookieState !== req.query.state) {
      if (!isDriveFlow && !cookieState && req.user?.status === 'active') {
        return res.redirect('/');
      }
      insertServiceLog({
        level: 'warn',
        source: 'auth',
        method: req.method,
        path: '/auth/google/callback',
        statusCode: 400,
        message: 'Google OAuth callback selhal: neplatný nebo chybějící stavový token (state cookie).',
        details: { hasCookieState: Boolean(cookieState), hasQueryState: Boolean(req.query.state), hasSession: Boolean(req.user), redirectUri, isDriveFlow }
      });
      return res.redirect(failRedirect('invalid_state'));
    }
    if (isDriveFlow) {
      // #262: refresh_token jen pro oprávněnou relaci, která state sama vytvořila (před výměnou kódu).
      const perms = permissions(req.user);
      const reason = !perms.canService && !perms.superadmin ? 'forbidden'
        : (!isDriveOAuthStateBoundTo(cookieState, parseCookies(req)[SESSION_COOKIE]) ? 'invalid_state' : '');
      if (reason) {
        insertServiceLog({ level: 'warn', source: 'auth', method: req.method, path: '/auth/google/callback', statusCode: 403, actor: req.user ? actorOf(req.user) : null, message: `Připojení Google Disku zamítnuto (${reason}).`, details: { hasSession: Boolean(req.user), redirectUri } });
        return res.redirect(failRedirect(reason));
      }
    }
    if (!req.query.code) {
      insertServiceLog({
        level: 'warn',
        source: 'auth',
        method: req.method,
        path: '/auth/google/callback',
        statusCode: 400,
        message: 'Google OAuth callback neobsahoval autorizační kód (code).',
        details: { redirectUri, isDriveFlow }
      });
      return res.redirect(failRedirect('missing_code'));
    }

    const client = new OAuth2Client(config.googleClientId, config.googleClientSecret, redirectUri);
    const { tokens } = await client.getToken(String(req.query.code));
    const ticket = tokens.id_token
      ? await client.verifyIdToken({ idToken: tokens.id_token, audience: config.googleClientId })
      : null;
    const p = ticket ? ticket.getPayload() : null;

    if (isDriveFlow) {
      const driveStatus = saveDriveBackupTokens({
        email: p?.email || '',
        refreshToken: tokens.refresh_token || ''
      });
      if (!driveStatus.connected) {
        throw new Error('Google neposkytl obnovovací token (refresh_token) pro trvalé připojení Disku.');
      }
      audit({
        actor: req.user ? actorOf(req.user) : (p?.email || 'Systém'),
        action: 'drive_connect',
        note: `Připojen Google Disk pro zálohy (${driveStatus.email || 'účet Google'})`
      });
      return res.redirect('/service?tab=backups&drive_connected=1');
    }

    if (!p?.email || !p.email_verified) {
      insertServiceLog({
        level: 'warn',
        source: 'auth',
        method: req.method,
        path: '/auth/google/callback',
        statusCode: 403,
        message: 'Google OAuth přihlášení zamítnuto: e-mail účtu není ověřený.',
        details: { email: p?.email || null, emailVerified: Boolean(p?.email_verified) }
      });
      return res.redirect('/?login_error=' + encodeURIComponent('email_unverified'));
    }

    const email = p.email.toLowerCase();
    const isSuper = isRootOwner({ email }) || config.superadminEmails.includes(email);
    let user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!user) {
      db.prepare(
        "INSERT INTO users (email, name, picture, role, status, created_at) VALUES (?, ?, ?, ?, ?, ?)"
      ).run(email, p.name ?? '', p.picture ?? '', isSuper ? 'superadmin' : 'admin', isSuper ? 'active' : 'pending', nowLocal());
      user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      audit({ actor: 'Systém', action: 'user_signup', note: `Nový účet ${email} (${isSuper ? 'superadmin z .env' : 'čeká na schválení'})` });
    } else {
      db.prepare('UPDATE users SET name = ?, picture = ? WHERE id = ?').run(p.name ?? user.name, p.picture ?? user.picture, user.id);
      if (isSuper && (user.role !== 'superadmin' || user.status !== 'active')) {
        db.prepare("UPDATE users SET role = 'superadmin', status = 'active' WHERE id = ?").run(user.id);
      }
    }
    createSession(res, user.id, req);
    res.redirect('/');
  } catch (e) {
    console.error('[auth] Google callback:', e);
    insertServiceLog({
      level: 'error',
      source: 'auth',
      method: req.method,
      path: '/auth/google/callback',
      statusCode: 500,
      message: `${isDriveFlow ? 'Připojení Google Disku' : 'Přihlášení přes Google'} selhalo: ${e.message}`,
      details: {
        redirectUri,
        isDriveFlow,
        code: e.code || null,
        responseData: e.response?.data || null,
        stack: e.stack || String(e)
      }
    });
    res.redirect(failRedirect(e.message || 'oauth_failed'));
  }
});

authRouter.get('/auth/dev/users', (req, res) => {
  if (!devLoginEnabled(req)) return res.status(403).json({ error: 'Nedostupné' });
  const users = db.prepare('SELECT id, email, name, role, status, is_test FROM users ORDER BY is_test DESC, id').all();
  res.json(users);
});

authRouter.post('/auth/dev/login', express.json(), (req, res) => {
  if (!devLoginEnabled(req)) return res.status(403).json({ error: 'Nedostupné' });
  const { userId, email } = req.body ?? {};
  let user = null;
  if (userId) user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(userId));
  else if (email) user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).trim().toLowerCase());
  if (!user) return res.status(404).json({ error: 'Uživatel nenalezen.' });
  createSession(res, user.id, req);
  res.json({ ok: true, user: publicUser(user) });
});

// 1-klikové rychlé přepnutí role přímo z administrace (pro snadné testování)
authRouter.post('/auth/dev/switch', express.json(), (req, res) => {
  if (!devLoginEnabled(req)) return res.status(403).json({ error: 'Nedostupné' });
  const { userId, email } = req.body ?? {};
  let user = null;
  if (userId) user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(userId));
  else if (email) user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).trim().toLowerCase());
  if (!user) return res.status(404).json({ error: 'Uživatel nenalezen.' });
  createSession(res, user.id, req);
  res.json({ ok: true, user: publicUser(user) });
});

// Logout spolehlivě jak přes GET link, tak přes POST AJAX
authRouter.all('/auth/logout', (req, res) => {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
  clearCookie(res, SESSION_COOKIE, req);
  clearCookie(res, STATE_COOKIE, req);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  if (req.method === 'GET' || req.query.redirect === '1') {
    return res.redirect('/?logout=1');
  }
  res.json({ ok: true });
});

authRouter.get('/api/me', (req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.json({
    user: publicUser(req.user),
    googleLogin: googleLoginConfigured(),
    devLogin: devLoginEnabled(req),
    columns: COLUMNS,
    groups: GROUPS,
    currentEditionFormId: getCurrentEditionFormId(),
  });
});
