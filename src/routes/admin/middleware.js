import crypto from 'node:crypto';
import { requireActive, requireAjax, requireSuperadmin as baseRequireSuperadmin } from '../../auth.js';

const MIN_TICKETS_API_TOKEN_LEN = 16;

/**
 * Bezpečně (timing-safe) ověří Bearer hlavičku proti nakonfigurovanému TICKETS_API_TOKEN.
 * Fail-closed: prázdný nebo krátký token (< 16 znaků) nikdy neprojde.
 */
export function verifyTicketsBearerToken(authHeader, configuredToken) {
  const match = /^Bearer\s+(.+)$/i.exec(String(authHeader ?? '').trim());
  if (!match) return false;
  const provided = match[1].trim();
  const expected = String(configuredToken ?? '').trim();
  if (!expected || expected.length < MIN_TICKETS_API_TOKEN_LEN || !provided) return false;

  const providedHash = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const expectedHash = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(providedHash, expectedHash);
}

/**
 * Autentizace pro /api/admin/feedback/*: podporuje buď běžnou admin cookie relaci,
 * nebo scoped Bearer API token (TICKETS_API_TOKEN) bez možnosti mazání ticketů.
 */
export function requireFeedbackAuth(req, res, next) {
  const authHeader = String(req.get('authorization') || '').trim();
  if (/^Bearer\b/i.test(authHeader)) {
    if (!verifyTicketsBearerToken(authHeader, process.env.TICKETS_API_TOKEN)) {
      return res.status(401).json({ error: 'Neplatný API token.' });
    }
    if (req.method === 'DELETE') {
      return res.status(403).json({ error: 'API token nemá oprávnění mazat tickety.' });
    }
    req.user = {
      id: null,
      email: 'ai-agent@mcadmin.local',
      name: 'AI Agent (API)',
      role: 'service-token',
      status: 'active'
    };
    req.perms = {
      columns: [],
      canService: true,
      superadmin: false,
      isRootOwner: false,
      isApiToken: true
    };
    return next();
  }
  return requireAuth(req, res, next);
}

/**
 * Kombinovaný autentizační a CSRF middleware pro admin routery.
 * Ověří hlavičku X-Requested-With u mutujících metod a aktivní relaci uživatele.
 */
export function requireAuth(req, res, next) {
  requireAjax(req, res, (err) => {
    if (err) return next(err);
    requireActive(req, res, next);
  });
}

/**
 * Middleware továrna pro kontrolu granulárního oprávnění (např. 'canBackups', 'canAudit', 'canEmail').
 * Superadmin má přístup vždy povolen.
 */
export function requirePermission(permKey, customMessage = 'Nemáte oprávnění k této akci.') {
  return (req, res, next) => {
    if (!req.perms?.superadmin && !req.perms?.[permKey]) {
      return res.status(403).json({ error: customMessage });
    }
    next();
  };
}

/**
 * Middleware pro kontrolu role superadmina.
 * Lze použít buď přímo jako middleware `requireSuperadmin`, nebo zavolat s vlastní chybovou hláškou `requireSuperadmin('...')`.
 */
export function requireSuperadmin(reqOrMessage, res, next) {
  if (typeof reqOrMessage === 'string') {
    const customMessage = reqOrMessage;
    return (req, res2, next2) => {
      if (!req.perms?.superadmin) {
        return res2.status(403).json({ error: customMessage });
      }
      next2();
    };
  }
  return baseRequireSuperadmin(reqOrMessage, res, next);
}

export { requireActive, requireAjax };
