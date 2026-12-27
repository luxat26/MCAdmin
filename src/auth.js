import crypto from 'node:crypto';
import express from 'express';
import { OAuth2Client } from 'google-auth-library';
import { config, googleLoginConfigured, isProductionEnvironment } from './config.js';
import { tx, audit, getCurrentEditionFormId } from './db.js';
import {
  findUserByIdOrEmail, listDevUsers, findUserBySessionTokenHash,
  createUserSession, deleteSessionByTokenHash, deleteUserSessions, upsertOAuthUser,
} from './db/repos/users.repo.js';
import { insertServiceLog } from './db/repos/service-log.repo.js';
import { saveDriveBackupTokens } from './services/drive-backup.service.js';
import { createDriveOAuthState, isDriveOAuthStateBoundTo } from './services/drive-oauth-state.js';
import { COLUMNS, GROUPS } from './fields.js';
import { nowLocal } from './validate.js';
import {
  ROOT_OWNER_EMAIL, isRootOwner, parseCookies, permissions, publicUser,
  actorOf, PROXY_OR_TUNNEL_HEADERS, isLocalRequest, devLoginEnabled,
} from './domain/auth-policy.js';

export {
  ROOT_OWNER_EMAIL, isRootOwner, parseCookies, permissions, publicUser,
  actorOf, PROXY_OR_TUNNEL_HEADERS, isLocalRequest, devLoginEnabled,
};

const SESSION_COOKIE = 'mc_sid';
const STATE_COOKIE = 'mc_oauth_state';
const SESSION_DAYS = 7;
const secureByConfig = config.baseUrl.startsWith('https://');

function isSecureCookie(req) {
  if (secureByConfig) return true;
  const proto = String(req?.headers?.['x-forwarded-proto'] || req?.protocol || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function appendCookie(res, parts, req) {
  if (isSecureCookie(req)) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

function setCookie(res, name, value, { maxAge, httpOnly = true, req = null } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'SameSite=Lax'];
  if (httpOnly) parts.push('HttpOnly');
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
  appendCookie(res, parts, req);
}

function clearCookie(res, name, req = null) {
  appendCookie(res, [`${name}=`, 'Path=/', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT', 'Max-Age=0', 'SameSite=Lax'], req);
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function createSession(res, userId, req = null) {
  const token = crypto.randomBytes(32).toString('base64url');
  createUserSession({
    tokenHash: sha256(token),
    userId,
    expiresAt: Date.now() + SESSION_DAYS * 86400_000,
    loginAt: nowLocal(),
  });
  setCookie(res, SESSION_COOKIE, token, { maxAge: SESSION_DAYS * 86400, req });
}

/**
 * Odstraní všechny aktivní sessions daného uživatele.
 * @param {number} userId
 */
export function destroyUserSessions(userId) {
  deleteUserSessions(userId);
}

/**
 * Middleware: načte přihlášeného uživatele do `req.user`.
 * @param {import('express').Request} req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 */
export function loadUser(req, _res, next) {
  const token = parseCookies(req)[SESSION_COOKIE];
  req.user = null;
  if (token) {
    const row = findUserBySessionTokenHash(sha256(token), Date.now());
    if (row) req.user = row;
  }
  next();
}

/** Middleware: vyžaduje přihlášeného a schváleného uživatele. */
export function requireActive(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Nejste přihlášeni.' });
  if (req.user.status !== 'active') return res.status(403).json({ error: 'Účet zatím nemá přístup.' });
  req.perms = permissions(req.user);
  next();
}

/** Middleware: vyžaduje roli superadmina. */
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

export const authRouter = express.Router();

export function getRequestBaseUrl(req) {
  if (isProductionEnvironment()) return config.baseUrl;
  const proto = (req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = (req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return host ? `${proto}://${host}` : config.baseUrl;
}

function logAuthIssue(req, { level = 'warn', path = '/auth/google/callback', statusCode = 400, actor = null, message, details } = {}) {
  insertServiceLog({ level, source: 'auth', method: req.method, path, statusCode, actor, message, details });
}

const createOAuthClient = (redirectUri) => new OAuth2Client(config.googleClientId, config.googleClientSecret, redirectUri);

authRouter.get('/auth/google', (req, res) => {
  if (!googleLoginConfigured()) {
    logAuthIssue(req, {
      level: 'error', path: req.originalUrl || '/auth/google', statusCode: 503,
      message: 'Google OAuth není nakonfigurován (chybí GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).',
      details: { baseUrl: getRequestBaseUrl(req) },
    });
    return res.status(503).send('Google přihlášení není nastaveno (chybí GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET v .env).');
  }
  const state = crypto.randomBytes(16).toString('hex');
  setCookie(res, STATE_COOKIE, state, { maxAge: 900, req });
  const client = createOAuthClient(`${getRequestBaseUrl(req)}/auth/google/callback`);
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
    logAuthIssue(req, {
      level: 'error', path: req.originalUrl || '/auth/google/drive-connect', statusCode: 503, actor: actorOf(req.user),
      message: 'Google Drive OAuth není nakonfigurován (chybí GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).',
    });
    return res.redirect('/service?tab=backups&drive_error=' + encodeURIComponent('Google OAuth není nakonfigurován v .env.'));
  }
  const state = createDriveOAuthState(parseCookies(req)[SESSION_COOKIE]);
  setCookie(res, STATE_COOKIE, state, { maxAge: 900, req });
  const client = createOAuthClient(`${getRequestBaseUrl(req)}/auth/google/callback`);
  res.redirect(client.generateAuthUrl({
    scope: ['openid', 'email', 'https://www.googleapis.com/auth/drive.file'],
    state, access_type: 'offline', prompt: 'consent', include_granted_scopes: true,
  }));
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
      logAuthIssue(req, {
        message: `Google OAuth vrátil chybu: ${oauthErr}`,
        details: { error: oauthErr, description: req.query.error_description || '', redirectUri, isDriveFlow },
      });
      return res.redirect(failRedirect(oauthErr));
    }
    if (!cookieState || cookieState !== req.query.state) {
      if (!isDriveFlow && !cookieState && req.user?.status === 'active') return res.redirect('/');
      logAuthIssue(req, {
        message: 'Google OAuth callback selhal: neplatný nebo chybějící stavový token (state cookie).',
        details: { hasCookieState: Boolean(cookieState), hasQueryState: Boolean(req.query.state), hasSession: Boolean(req.user), redirectUri, isDriveFlow },
      });
      return res.redirect(failRedirect('invalid_state'));
    }
    if (isDriveFlow) {
      // #262: refresh_token jen pro oprávněnou relaci, která state sama vytvořila (před výměnou kódu).
      const perms = permissions(req.user);
      const reason = !perms.canService && !perms.superadmin ? 'forbidden'
        : (!isDriveOAuthStateBoundTo(cookieState, parseCookies(req)[SESSION_COOKIE]) ? 'invalid_state' : '');
      if (reason) {
        logAuthIssue(req, { statusCode: 403, actor: req.user ? actorOf(req.user) : null, message: `Připojení Google Disku zamítnuto (${reason}).`, details: { hasSession: Boolean(req.user), redirectUri } });
        return res.redirect(failRedirect(reason));
      }
    }
    if (!req.query.code) {
      logAuthIssue(req, { message: 'Google OAuth callback neobsahoval autorizační kód (code).', details: { redirectUri, isDriveFlow } });
      return res.redirect(failRedirect('missing_code'));
    }

    const client = createOAuthClient(redirectUri);
    const { tokens } = await client.getToken(String(req.query.code));
    const ticket = tokens.id_token
      ? await client.verifyIdToken({ idToken: tokens.id_token, audience: config.googleClientId })
      : null;
    const p = ticket ? ticket.getPayload() : null;

    if (isDriveFlow) {
      tx(() => {
        const driveStatus = saveDriveBackupTokens({ email: p?.email || '', refreshToken: tokens.refresh_token || '' });
        if (!driveStatus.connected) {
          throw new Error('Google neposkytl obnovovací token (refresh_token) pro trvalé připojení Disku.');
        }
        audit({
          actor: req.user ? actorOf(req.user) : (p?.email || 'Systém'),
          action: 'drive_connect',
          note: `Připojen Google Disk pro zálohy (${driveStatus.email || 'účet Google'})`,
        });
      });
      return res.redirect('/service?tab=backups&drive_connected=1');
    }

    if (!p?.email || !p.email_verified) {
      logAuthIssue(req, { statusCode: 403, message: 'Google OAuth přihlášení zamítnuto: e-mail účtu není ověřený.', details: { email: p?.email || null, emailVerified: Boolean(p?.email_verified) } });
      return res.redirect('/?login_error=' + encodeURIComponent('email_unverified'));
    }

    const email = p.email.toLowerCase();
    const isSuper = isRootOwner({ email }) || config.superadminEmails.includes(email);
    tx(() => {
      const user = upsertOAuthUser({ email, name: p.name ?? '', picture: p.picture ?? '', isSuper });
      createSession(res, user.id, req);
    });
    res.redirect('/');
  } catch (e) {
    console.error('[auth] Google callback:', e);
    logAuthIssue(req, {
      level: 'error',
      statusCode: 500,
      message: `${isDriveFlow ? 'Připojení Google Disku' : 'Přihlášení přes Google'} selhalo: ${e.message}`,
      details: { redirectUri, isDriveFlow, code: e.code || null, responseData: e.response?.data || null, stack: e.stack || String(e) },
    });
    res.redirect(failRedirect(e.message || 'oauth_failed'));
  }
});

authRouter.get('/auth/dev/users', (req, res) => {
  if (!devLoginEnabled(req)) return res.status(403).json({ error: 'Nedostupné' });
  res.json(listDevUsers());
});

function handleDevLogin(req, res) {
  if (!devLoginEnabled(req)) return res.status(403).json({ error: 'Nedostupné' });
  if (req.body !== undefined && (req.body === null || typeof req.body !== 'object' || Array.isArray(req.body))) {
    return res.status(400).json({ error: 'Tělo požadavku musí být JSON objekt.' });
  }
  const user = findUserByIdOrEmail(req.body ?? {});
  if (!user) return res.status(404).json({ error: 'Uživatel nenalezen.' });
  createSession(res, user.id, req);
  res.json({ ok: true, user: publicUser(user) });
}

authRouter.post('/auth/dev/login', express.json(), handleDevLogin);
// 1-klikové rychlé přepnutí role přímo z administrace (pro snadné testování)
authRouter.post('/auth/dev/switch', express.json(), handleDevLogin);

// Logout spolehlivě jak přes GET link, tak přes POST AJAX
authRouter.all('/auth/logout', (req, res) => {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token) deleteSessionByTokenHash(sha256(token));
  clearCookie(res, SESSION_COOKIE, req);
  clearCookie(res, STATE_COOKIE, req);
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  if (req.method === 'GET' || req.query.redirect === '1') return res.redirect('/?logout=1');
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
