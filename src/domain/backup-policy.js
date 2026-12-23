// =============================================================================
//  Layer 0 Domain: názvy záloh a čas další denní zálohy (#371)
// =============================================================================

const BACKUP_NAME_RE = /^(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])_([01]\d|2[0-3])([0-5]\d)([0-5]\d)(-[a-z0-9-]+)?$/;

/**
 * Čas vytvoření zálohy podle názvu složky (`YYYY-MM-DD_HHMMSS[-důvod]`), pro jiný název null.
 * @param {unknown} name
 * @returns {Date|null}
 */
export function parseBackupTime(name) {
  const match = BACKUP_NAME_RE.exec(String(name ?? ''));
  if (!match) return null;
  const [y, m, d, h, min, s] = match.slice(1, 7).map(Number);
  return new Date(y, m - 1, d, h, min, s);
}

/**
 * @param {unknown} name
 * @returns {boolean}
 */
export const isBackupName = (name) => parseBackupTime(name) !== null;

/**
 * Nejbližší denní termín po `after`; `setHours` počítá v místním čase, takže sedí i při změně času.
 * @param {number} hour 0–23
 * @param {Date} after
 * @returns {Date}
 */
export function nextBackupTime(hour, after) {
  const next = new Date(after);
  next.setHours(hour, 0, 0, 0);
  if (next <= after) {
    next.setDate(next.getDate() + 1);
    next.setHours(hour, 0, 0, 0);
  }
  return next;
}

/**
 * Prodleva časovače do termínu, nejméně 1 s.
 * @param {Date} next
 * @param {Date} [now=new Date()]
 * @returns {number}
 */
export const backupDelay = (next, now = new Date()) => Math.max(1000, next.getTime() - now.getTime());
