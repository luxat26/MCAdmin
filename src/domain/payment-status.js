/**
 * Pure domain helpers for computing payment status color categories
 * (green = paid or 0 CZK, orange = unpaid within 7 days, red = unpaid > 7 days).
 */

export const PAYMENT_OVERDUE_DAYS = 7;
export const PAYMENT_OVERDUE_MS = PAYMENT_OVERDUE_DAYS * 24 * 60 * 60 * 1000;

export const PAYMENT_COLOR_VALUES = ['green', 'orange', 'red'];

export const PAYMENT_COLOR_LABELS = {
  green: '🟢 Zaplaceno',
  orange: '🟠 Nezaplaceno (do 7 dnů)',
  red: '🔴 Nezaplaceno (déle než 7 dnů)',
};

/**
 * Parses a price string like "0", "0 Kč", "1 700 Kč" into a finite number,
 * or returns null if empty / non-numeric.
 * @param {unknown} raw
 * @returns {number | null}
 */
export function parsePriceNumber(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  const cleaned = String(raw).replace(/\s+/g, '').replace(/kč|czk|eur|€/gi, '').replace(',', '.').trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

/**
 * Parses SQLite local datetime ("YYYY-MM-DD HH:mm:ss") or ISO timestamp to epoch ms.
 * @param {unknown} raw
 * @returns {number | null}
 */
export function parseTimestampMs(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const isoLike = s.includes('T') ? s : s.replace(' ', 'T');
  const ms = Date.parse(isoLike);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Computes the payment highlight color for a registration record.
 * - 'green': payment_status is 'Zaplaceno' (case-insensitive) OR explicit total_price === 0
 * - 'red': unpaid AND created_at is strictly older than 7 days from nowMs
 * - 'orange': unpaid within 7 days (or missing/unparseable created_at)
 *
 * @param {{ payment_status?: string, total_price?: string | number, created_at?: string }} record
 * @param {number} [nowMs=Date.now()]
 * @returns {'green' | 'orange' | 'red'}
 */
export function computePaymentColor(record, nowMs = Date.now()) {
  const status = String(record?.payment_status ?? '').trim().toLowerCase();
  if (status === 'zaplaceno') return 'green';

  const price = parsePriceNumber(record?.total_price);
  if (price === 0) return 'green';

  const createdMs = parseTimestampMs(record?.created_at);
  if (createdMs !== null && (nowMs - createdMs) > PAYMENT_OVERDUE_MS) {
    return 'red';
  }
  return 'orange';
}
