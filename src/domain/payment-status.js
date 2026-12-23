/**
 * Pure domain helpers for computing payment status color categories
 * (green = paid/overpaid or 0 CZK, orange = unpaid within the due period, red = unpaid past it).
 */

import { PAYMENT_STATUSES } from './payment-matching.js';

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
 * True when a registration costs exactly 0 and nobody set another state than the default: nothing to pay.
 * An empty or unreadable price is not 0.
 * @param {{ payment_status?: string, total_price?: string | number }} record
 * @returns {boolean}
 */
export function isNothingToPay(record) {
  const status = String(record?.payment_status ?? '').trim();
  return (status === '' || status === PAYMENT_STATUSES.PENDING) && parsePriceNumber(record?.total_price) === 0;
}

/**
 * Row as it should be shown: a free registration stored as waiting for payment has no payment state.
 * @template {object} T
 * @param {T} record
 * @returns {T}
 */
export function withShownPaymentStatus(record) {
  return record?.payment_status && isNothingToPay(record) ? { ...record, payment_status: '' } : record;
}

/**
 * Payment color computed only from the columns the admin may see (ADR-003), so it reveals none of the others:
 * without the price a free registration looks unpaid, without the registration date nothing is past due.
 * @param {object} record
 * @param {string[]} columns
 * @param {number} [nowMs]
 * @param {number} [dueDays]
 * @returns {'green' | 'orange' | 'red'}
 */
export function visiblePaymentColor(record, columns, nowMs, dueDays) {
  const visible = Object.fromEntries(['payment_status', 'total_price', 'created_at'].filter((k) => columns.includes(k)).map((k) => [k, record?.[k]]));
  return computePaymentColor(visible, nowMs, dueDays);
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
