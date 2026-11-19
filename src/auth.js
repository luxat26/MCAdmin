import crypto from 'node:crypto';
import express from 'express';
import { OAuth2Client } from 'google-auth-library';
import { config, googleLoginConfigured } from './config.js';
import { db, audit } from './db.js';
import { insertServiceLog } from './db/repos/service-log.repo.js';
import { COLUMNS, COLUMN_KEYS } from './fields.js';
import { nowLocal } from './validate.js';

const SESSION_COOKIE = 'mc_sid';
const STATE_COOKIE = 'mc_oauth_state';
const SESSION_DAYS = 7;
const secureByConfig = config.baseUrl.startsWith('https://');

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
      canExport: false,
      canEdit: false,
      canDelete: false,
      canCreate: false,
      canSync: false,
      canBackups: false,
      canAudit: false,
      canStats: false,
      canEmail: false,
      canService: false,
      superadmin: false
    };
  }
  if (user.role === 'superadmin') {
    return {
      columns: [...COLUMN_KEYS],
      canExport: true,
      canEdit: true,
      canDelete: true,
      canCreate: true,
      canSync: true,
      canBackups: true,
      canAudit: true,
      canStats: true,
      canEmail: true,
      canService: true,
      superadmin: true
    };
  }
  let cols = [];
  try {
    cols = JSON.parse(user.columns);
  } catch {}
  const allowed = new Set(cols);
  return {
    columns: COLUMN_KEYS.filter((k) => allowed.has(k)), // pořadí podle konfigurace
    canExport: !!user.can_export,
    canEdit: !!user.can_edit,
    canDelete: !!user.can_delete,
    canCreate: !!user.can_create,
    canSync: !!user.can_sync,
    canBackups: !!user.can_backups,
    canAudit: !!user.can_audit,
    canStats: !!user.can_stats,
    canEmail: !!user.can_email,
    canService: !!user.can_service,
    superadmin: false,
  };
}

export function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    picture: u.picture,
    role: u.role,
    status: u.status,
    isTest: !!u.is_test,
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
    canExport: !!u.can_export,
    canEdit: !!u.can_edit,
    canDelete: !!u.can_delete,
    canCreate: !!u.can_create,
    canSync: !!u.can_sync,
    canBackups: !!u.can_backups,
    canAudit: !!u.can_audit,
    canStats: !!u.can_stats,
    canEmail: !!u.can_email,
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
  setCookie(res, STATE_COOKIE, state, { maxAge: 600, req });
  const redirectUri = `${getRequestBaseUrl(req)}/auth/google/callback`;
  const client = new OAuth2Client(config.googleClientId, config.googleClientSecret, redirectUri);
  res.redirect(client.generateAuthUrl({ scope: ['openid', 'email', 'profile'], state, prompt: 'select_account' }));
});

authRouter.get('/auth/google/callback', async (req, res) => {
  const redirectUri = `${getRequestBaseUrl(req)}/auth/google/callback`;
  try {
    const state = parseCookies(req)[STATE_COOKIE];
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
        details: { error: oauthErr, description: req.query.error_description || '', redirectUri }
      });
      return res.redirect('/admin?login_error=' + encodeURIComponent(oauthErr));
    }
    if (!state || state !== req.query.state) {
      insertServiceLog({
        level: 'warn',
        source: 'auth',
        method: req.method,
        path: '/auth/google/callback',
        statusCode: 400,
        message: 'Google OAuth callback selhal: neplatný nebo chybějící stavový token (state cookie).',
        details: { hasCookieState: Boolean(state), hasQueryState: Boolean(req.query.state), redirectUri }
      });
      return res.redirect('/admin?login_error=' + encodeURIComponent('invalid_state'));
    }
    if (!req.query.code) {
      insertServiceLog({
        level: 'warn',
        source: 'auth',
        method: req.method,
        path: '/auth/google/callback',
        statusCode: 400,
        message: 'Google OAuth callback neobsahoval autorizační kód (code).',
        details: { redirectUri }
      });
      return res.redirect('/admin?login_error=' + encodeURIComponent('missing_code'));
    }

    const client = new OAuth2Client(config.googleClientId, config.googleClientSecret, redirectUri);
    const { tokens } = await client.getToken(String(req.query.code));
    const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: config.googleClientId });
    const p = ticket.getPayload();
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
      return res.redirect('/admin?login_error=' + encodeURIComponent('email_unverified'));
    }

    const email = p.email.toLowerCase();
    const isSuper = config.superadminEmails.includes(email);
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
    res.redirect('/admin');
  } catch (e) {
    console.error('[auth] Google callback:', e);
    insertServiceLog({
      level: 'error',
      source: 'auth',
      method: req.method,
      path: '/auth/google/callback',
      statusCode: 500,
      message: `Přihlášení přes Google selhalo: ${e.message}`,
      details: {
        redirectUri,
        code: e.code || null,
        responseData: e.response?.data || null,
        stack: e.stack || String(e)
      }
    });
    res.redirect('/admin?login_error=' + encodeURIComponent(e.message || 'oauth_failed'));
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
    return res.redirect('/admin?logout=1');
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
  });
});
