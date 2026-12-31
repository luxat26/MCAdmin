import { COLUMN_BY_KEY } from '../fields.js';
import { fold } from '../validate.js';
import { calculateAge } from '../stats.js';
import { parsePriceNumber } from './payment-status.js';

export const NO_CHIP_TEXT_COLUMNS = new Set([
  'email',
  'phone',
  'parent_phone',
  'emergency_phone',
  'variable_symbol',
  'allergies',
  'feedback_note',
  'street_number',
]);

export const TEXT_FILTER_MODES = ['contains', 'not_contains', 'starts_with', 'empty', 'not_empty'];

const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Extracts a validated ISO calendar date ("YYYY-MM-DD") from ISO date/datetime
 * or Czech D.M.YYYY strings, or returns null when invalid.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function extractIsoDate(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;

  let y;
  let m;
  let d;
  let match;

  if ((match = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/))) {
    y = Number(match[1]);
    m = Number(match[2]);
    d = Number(match[3]);
  } else if ((match = s.match(/^(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{4})(?:\s+.*)?$/))) {
    d = Number(match[1]);
    m = Number(match[2]);
    y = Number(match[3]);
  } else {
    return null;
  }

  if (y < 1000 || y > 9999 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }

  return `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`;
}

/**
 * Resolves the UI/domain filter kind for a column definition or column key.
 * @param {string | object} colOrKey
 * @returns {'date_range' | 'number_range' | 'categorical' | 'text'}
 */
export function getColumnFilterKind(colOrKey) {
  const col = typeof colOrKey === 'string' ? COLUMN_BY_KEY[colOrKey] : colOrKey;
  if (!col) return 'text';
  if (col.type === 'datetime' || col.type === 'date') return 'date_range';
  if (col.type === 'number' || col.key === 'total_price') return 'number_range';
  if (col.type === 'bool' || col.type === 'select' || (Array.isArray(col.options) && col.options.length > 0)) {
    return 'categorical';
  }
  return 'text';
}

/**
 * Normalizes a single range segment ({ from, to }) for date_range, number_range, or age mode.
 * Fills a missing bound from the other and orders from <= to.
 * @param {object} seg
 * @param {'date_range' | 'number_range' | 'categorical' | 'text'} kind
 * @param {string} [rangeMode]
 * @returns {{ from: string | number, to: string | number } | null}
 */
export function normalizeRangeEntry(seg, kind, rangeMode) {
  if (!seg || typeof seg !== 'object') return null;

  if (kind === 'date_range' && rangeMode !== 'age') {
    let from = extractIsoDate(seg.from);
    let to = extractIsoDate(seg.to);
    if (!from && !to) return null;
    if (!from) from = to;
    if (!to) to = from;
    if (from > to) [from, to] = [to, from];
    return { from, to };
  }

  if (kind === 'number_range' || (kind === 'date_range' && rangeMode === 'age')) {
    let from = parsePriceNumber(seg.from);
    let to = parsePriceNumber(seg.to);
    if (from === null && to === null) return null;
    if (from === null) from = to;
    if (to === null) to = from;
    if (from > to) [from, to] = [to, from];
    return { from, to };
  }

  return null;
}

/**
 * Returns true if the column filter definition actively restricts rows.
 * @param {string} key
 * @param {unknown} f
 * @returns {boolean}
 */
export function isColumnFilterActive(key, f) {
  if (!f) return false;
  if (Array.isArray(f)) return f.length > 0;
  if (typeof f !== 'object') return false;

  if (Array.isArray(f.values) && f.values.length > 0) return true;
  if (f.text && String(f.text).trim() !== '') return true;
  if (Array.isArray(f.ranges) && f.ranges.length > 0) return true;
  if (f.includeEmpty === true) return true;
  if (f.mode === 'empty' || f.mode === 'not_empty') return true;

  if (f.op === 'empty') return true;
  if (f.op === 'between' && (f.from || f.to)) return true;
  if ((f.op === 'contains' || f.op === 'eq') && f.value !== undefined && f.value !== '') return true;

  return false;
}

/**
 * Checks whether a single registration row satisfies a column filter.
 * Supports legacy filter shapes (array, op) as well as multi-range, age-range,
 * empty-value inclusion, and comma-separated text modes.
 * @param {object} row
 * @param {string} key
 * @param {unknown} f
 * @param {Date} [now=new Date()]
 * @returns {boolean}
 */
export function matchesColumnFilter(row, key, f, now = new Date()) {
  if (!f) return true;

  if (Array.isArray(f)) {
    if (!f.length) return true;
    const set = new Set(f.map((v) => String(v ?? '').trim()));
    return set.has(String(row?.[key] ?? '').trim());
  }

  if (typeof f !== 'object') return true;

  if (f.op === 'contains' && f.value) {
    const needle = fold(f.value);
    if (!fold(row?.[key] ?? '').includes(needle)) return false;
  } else if (f.op === 'eq' && f.value !== undefined && f.value !== '') {
    if (row?.[key] !== f.value) return false;
  } else if (f.op === 'between' && (f.from || f.to)) {
    const v = String(row?.[key] ?? '').slice(0, 10);
    if (!v) return false;
    if ((f.from && v < f.from) || (f.to && v > f.to)) return false;
  } else if (f.op === 'empty') {
    if (!(f.value ? !row?.[key] : !!row?.[key])) return false;
  }

  const kind = getColumnFilterKind(key);

  // Range filters (multi-segment OR logic)
  const hasRawRanges = Array.isArray(f.ranges) && f.ranges.length > 0;
  const isRangeEmptyOnly = (kind === 'date_range' || kind === 'number_range') && Boolean(f.includeEmpty);
  if (hasRawRanges || isRangeEmptyOnly) {
    let effectiveKind = kind;
    if (effectiveKind !== 'date_range' && effectiveKind !== 'number_range') {
      if (f.rangeMode === 'age') effectiveKind = 'date_range';
      else if (hasRawRanges && extractIsoDate(f.ranges[0]?.from ?? f.ranges[0]?.to)) effectiveKind = 'date_range';
      else effectiveKind = 'number_range';
    }

    const normalizedRanges = (Array.isArray(f.ranges) ? f.ranges : [])
      .map((seg) => normalizeRangeEntry(seg, effectiveKind, f.rangeMode))
      .filter(Boolean);

    if (normalizedRanges.length > 0 || f.includeEmpty) {
      let val = null;
      if (effectiveKind === 'date_range' && f.rangeMode === 'age') {
        val = calculateAge(row?.[key], now);
      } else if (effectiveKind === 'date_range') {
        val = extractIsoDate(row?.[key]);
      } else {
        val = parsePriceNumber(row?.[key]);
      }

      if (val === null) {
        if (!f.includeEmpty) return false;
      } else {
        if (normalizedRanges.length === 0) return false;
        if (!normalizedRanges.some((seg) => val >= seg.from && val <= seg.to)) return false;
      }
    }
  }

  // Categorical / chip selection + includeEmpty
  const cellVal = String(row?.[key] ?? '').trim();
  if ((Array.isArray(f.values) && f.values.length > 0) || (kind === 'categorical' && Boolean(f.includeEmpty))) {
    const valSet = new Set((f.values || []).map((v) => String(v ?? '').trim()));
    const matchesVal = (Boolean(f.includeEmpty) && cellVal === '') || valSet.has(cellVal);
    if (!matchesVal) return false;
  }

  // Text modes (contains, not_contains, starts_with, empty, not_empty)
  const mode = TEXT_FILTER_MODES.includes(f.mode) ? f.mode : 'contains';
  if (mode === 'empty') {
    if (cellVal !== '') return false;
  } else if (mode === 'not_empty') {
    if (cellVal === '') return false;
  } else if (f.text && String(f.text).trim() !== '') {
    const terms = String(f.text)
      .split(',')
      .map((s) => fold(s.trim()))
      .filter(Boolean);
    if (terms.length > 0) {
      const foldedCell = fold(cellVal);
      if (mode === 'contains' && !terms.some((t) => foldedCell.includes(t))) return false;
      if (mode === 'not_contains' && !terms.every((t) => !foldedCell.includes(t))) return false;
      if (mode === 'starts_with' && !terms.some((t) => foldedCell.startsWith(t))) return false;
    }
  }

  return true;
}

/**
 * Computes column filter metadata strictly over allowedColumns (ADR-003).
 * @param {object[]} rows
 * @param {string[]} allowedColumns
 * @param {Date} [now=new Date()]
 * @returns {Record<string, object>}
 */
export function buildColumnFilterMetadata(rows, allowedColumns, now = new Date()) {
  const coll = new Intl.Collator('cs', { numeric: true, sensitivity: 'base' });
  const meta = {};

  for (const key of allowedColumns || []) {
    const col = COLUMN_BY_KEY[key];
    if (!col) continue;

    const kind = getColumnFilterKind(col);
    let emptyCount = 0;
    let nonEmptyCount = 0;

    if (kind === 'date_range') {
      let minDate = null;
      let maxDate = null;
      let minAge = null;
      let maxAge = null;

      for (const r of rows) {
        const iso = extractIsoDate(r?.[key]);
        if (!iso) {
          emptyCount++;
          continue;
        }
        nonEmptyCount++;
        if (minDate === null || iso < minDate) minDate = iso;
        if (maxDate === null || iso > maxDate) maxDate = iso;

        if (key === 'birth_date') {
          const age = calculateAge(r?.[key], now);
          if (age !== null) {
            if (minAge === null || age < minAge) minAge = age;
            if (maxAge === null || age > maxAge) maxAge = age;
          }
        }
      }

      const entry = {
        kind,
        totalCount: rows.length,
        emptyCount,
        nonEmptyCount,
        minDate,
        maxDate,
      };
      if (key === 'birth_date') {
        entry.supportsAgeMode = true;
        entry.minAge = minAge;
        entry.maxAge = maxAge;
      }
      meta[key] = entry;
      continue;
    }

    if (kind === 'number_range') {
      let minNum = null;
      let maxNum = null;
      let decimals = 0;

      for (const r of rows) {
        const num = parsePriceNumber(r?.[key]);
        if (num === null) {
          emptyCount++;
          continue;
        }
        nonEmptyCount++;
        decimals = Math.max(decimals, Math.min(4, (String(num).split('.')[1] || '').length));
        if (minNum === null || num < minNum) minNum = num;
        if (maxNum === null || num > maxNum) maxNum = num;
      }

      meta[key] = {
        kind,
        totalCount: rows.length,
        emptyCount,
        nonEmptyCount,
        minNum,
        maxNum,
        step: Number((10 ** -decimals).toFixed(decimals)),
        unit: key === 'total_price' ? 'Kč' : '',
      };
      continue;
    }

    // Text or categorical
    const counts = new Map();
    for (const r of rows) {
      const val = String(r?.[key] ?? '').trim();
      if (!val) {
        emptyCount++;
        continue;
      }
      nonEmptyCount++;
      counts.set(val, (counts.get(val) || 0) + 1);
    }

    if (kind === 'text') {
      const chips = NO_CHIP_TEXT_COLUMNS.has(key)
        ? []
        : Array.from(counts.entries())
            .filter(([, count]) => count >= 2)
            .map(([value, count]) => ({ value, count }))
            .sort((a, b) => b.count - a.count || coll.compare(a.value, b.value))
            .slice(0, 25);

      meta[key] = {
        kind,
        totalCount: rows.length,
        emptyCount,
        nonEmptyCount,
        distinctCount: counts.size,
        chips,
      };
      continue;
    }

    meta[key] = {
      kind,
      totalCount: rows.length,
      emptyCount,
      nonEmptyCount,
      distinctCount: counts.size,
    };
  }

  return meta;
}
