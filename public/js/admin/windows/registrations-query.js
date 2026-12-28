// =============================================================================
//  Win98 Admin Module: Dotaz na registrace podle filtrů, hledání a ročníku (společný pro tabulku a rozesílky)
// =============================================================================

import { adminState } from '../core/index.js';
import { buildActiveFiltersPayload } from '../core/filter-controls.js?v=37';

/** Sends every active filter: the server answers one it cannot evaluate with nothing, dropping it here would show everybody (#485). */
export function getActiveFiltersPayload(filtersSource = adminState.columnFilters) {
  return buildActiveFiltersPayload(filtersSource);
}

/** Edition part of the query; empty = all editions. */
export const formParam = () => {
  const formId = adminState.currentFormId;
  return formId && formId !== 'all' ? `&formId=${formId}` : '';
};

/** Query part shared by the table and the bulk send, so both address the same registrations. */
export function registrationFilterQuery() {
  const q = document.getElementById('searchInput')?.value?.trim() || '';
  return `&q=${encodeURIComponent(q)}&filters=${encodeURIComponent(JSON.stringify(getActiveFiltersPayload()))}${formParam()}`;
}
