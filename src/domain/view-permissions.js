// =============================================================================
//  Layer 0 Domain: Saved view permissions (ADR-003 for views and their Sheets tabs)
// =============================================================================

import { COLUMN_BY_KEY } from '../fields.js';
import { isColumnFilterActive } from './column-filters.js';
import { canSeeAllRegistrationColumns } from './email-history-visibility.js';

/** Derived (non-column) filter keys and the permission each of them requires. */
const DERIVED_FILTER_ACCESS = {
  _payment_color: (perms) => perms.columns.includes('payment_status'),
  _email_history: (perms) => perms.canEmail,
  _live_mail_history: (perms) => perms.canLiveMail,
};

const isKnownFilterKey = (key) => Object.hasOwn(DERIVED_FILTER_ACCESS, key) || Object.hasOwn(COLUMN_BY_KEY, key);

/** A filter by the subject of a sent message needs all columns, because the subject may contain any of them. */
const isHiddenSubjectFilter = (key, f, perms) =>
  (key === '_email_history' || key === '_live_mail_history')
  && [].concat(Array.isArray(f) ? f : f?.values ?? []).some((v) => String(v).startsWith('subj:'))
  && !canSeeAllRegistrationColumns(perms);

/**
 * Whether a user may export views to Google Sheets and keep them synchronized.
 * @param {Record<string, any>} perms Output of permissions()
 * @returns {boolean}
 */
export const canSyncViews = (perms) => Boolean(perms.superadmin || (perms.accessAdmin && perms.canExport));

function parseFilters(filters) {
  let source = filters;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch {
      return {};
    }
  }
  return source && typeof source === 'object' && !Array.isArray(source) ? source : {};
}

/**
 * Drops filters the user is not allowed to evaluate. Accepts an object or its JSON string.
 * @param {unknown} filters
 * @param {Record<string, any>} perms Output of permissions()
 * @returns {Record<string, any>}
 */
export function restrictViewFilters(filters, perms) {
  const source = parseFilters(filters);
  if (perms.superadmin) return source;
  return Object.fromEntries(
    Object.entries(source).filter(([key]) =>
      Object.hasOwn(DERIVED_FILTER_ACCESS, key) ? DERIVED_FILTER_ACCESS[key](perms) : perms.columns.includes(key)
    )
  );
}

/**
 * Whether an active filter cannot be evaluated: it needs a column or permission the user does not have, or a question
 * that was deleted (#485). Dropping such a filter would widen the result (and the bulk e-mail, export or print made
 * from it), so callers must return nothing or refuse (#344).
 * @param {unknown} filters Object or its JSON string
 * @param {Record<string, any>} perms Output of permissions()
 * @returns {boolean}
 */
export function hasForbiddenFilter(filters, perms) {
  const source = parseFilters(filters);
  const permitted = restrictViewFilters(source, perms);
  return Object.entries(source).some(([key, f]) =>
    isColumnFilterActive(key, f)
    && (!isKnownFilterKey(key) || !Object.hasOwn(permitted, key) || isHiddenSubjectFilter(key, f, perms))
  );
}

/**
 * Trims the columns and filters of a saved view config to what the user may see.
 * @param {unknown} config
 * @param {Record<string, any>} perms Output of permissions()
 * @returns {Record<string, any>}
 */
export function restrictViewConfig(config, perms) {
  const cfg = config && typeof config === 'object' && !Array.isArray(config) ? { ...config } : {};
  if (perms.superadmin) return cfg;
  if (cfg.columns !== undefined) {
    cfg.columns = Array.isArray(cfg.columns) ? cfg.columns.filter((k) => perms.columns.includes(k)) : [];
  }
  if (cfg.filters !== undefined) cfg.filters = restrictViewFilters(cfg.filters, perms);
  return cfg;
}
