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

/** Největší prodleva časovače (25 h kryje i podzimní změnu času a nikdy nepřeteče 32bit setTimeout). */
export const MAX_BACKUP_DELAY_MS = 25 * 3600_000;
/** Tolerance předčasného probuzení časovače Node.js (ochrana #371 proti dvojí záloze). */
export const EARLY_WAKE_MS = 60_000;

/**
 * Základní čas pro výpočet další zálohy: `lastRun` se použije jen při drobném předčasném probuzení
 * (#371), jinak se bere `now`, aby posun hodin zpět nezastavil zálohy.
 * @param {Date} [now=new Date()]
 * @param {Date} [lastRun=new Date(0)]
 * @returns {Date}
 */
export function backupAnchor(now = new Date(), lastRun = new Date(0)) {
  const nowMs = now.getTime();
  const lastMs = lastRun.getTime();
  return lastMs > nowMs && lastMs - nowMs <= EARLY_WAKE_MS ? new Date(lastMs) : new Date(nowMs);
}

/**
 * Nastala už doba plánované zálohy (s tolerancí předčasného probuzení)?
 * @param {Date} target
 * @param {Date} [now=new Date()]
 * @returns {boolean}
 */
export const isBackupDue = (target, now = new Date()) => target.getTime() - now.getTime() <= EARLY_WAKE_MS;

/**
 * Prodleva časovače do termínu, v rozmezí 1 s až MAX_BACKUP_DELAY_MS.
 * @param {Date} next
 * @param {Date} [now=new Date()]
 * @returns {number}
 */
export const backupDelay = (next, now = new Date()) => Math.min(MAX_BACKUP_DELAY_MS, Math.max(1000, next.getTime() - now.getTime()));
