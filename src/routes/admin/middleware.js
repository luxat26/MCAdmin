import { requireActive, requireAjax, requireSuperadmin as baseRequireSuperadmin } from '../../auth.js';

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
