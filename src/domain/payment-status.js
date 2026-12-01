/**
 * Pure domain helpers for computing payment status color categories
 * (green = paid/overpaid or 0 CZK, orange = unpaid within the due period, red = unpaid past it).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export const PAYMENT_COLOR_VALUES = ['green', 'orange', 'red'];

const PAYMENT_COLOR_LABELS = {
  green: '🟢 Zaplaceno',
  orange: '🟠 Nezaplaceno (do splatnosti)',
  red: '🔴 Nezaplaceno (po splatnosti)',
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
 * - 'green': payment_status is 'Zaplaceno' or 'Přeplatek' (case-insensitive) OR explicit total_price === 0
 * - 'red': unpaid AND created_at is strictly older than dueDays from nowMs
 * - 'orange': unpaid within dueDays (or missing/unparseable created_at)
 *
 * @param {{ payment_status?: string, total_price?: string | number, created_at?: string }} record
 * @param {number} [nowMs=Date.now()]
 * @param {number} [dueDays=14]
 * @returns {'green' | 'orange' | 'red'}
 */
export function computePaymentColor(record, nowMs = Date.now(), dueDays = 14) {
  const status = String(record?.payment_status ?? '').trim().toLowerCase();
  if (status === 'zaplaceno' || status === 'přeplatek') return 'green';

  const price = parsePriceNumber(record?.total_price);
  if (price === 0) return 'green';

  const createdMs = parseTimestampMs(record?.created_at);
  if (createdMs !== null && (nowMs - createdMs) > dueDays * DAY_MS) {
    return 'red';
  }
  return 'orange';
}
