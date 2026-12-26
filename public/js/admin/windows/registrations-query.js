// =============================================================================
//  Win98 Admin Module: Dotaz na registrace podle filtrů, hledání a ročníku (společný pro tabulku a rozesílky)
//  Importuje jen core: živou Poštu načítá admin.html i samostatně, okna by se tak vyhodnotila v jiném pořadí.
// =============================================================================

import { adminState } from '../core/index.js';
import { buildActiveFiltersPayload } from '../core/filter-controls.js?v=37';

export function isFilterKeyPermitted(key) {
  if (key === '_payment_color') return adminState.availableColumns.includes('payment_status');
  if (key === '_email_history') return Boolean(adminState.currentUser?.permissions?.canEmail || adminState.currentUser?.permissions?.superadmin);
  if (key === '_live_mail_history') return Boolean(adminState.currentUser?.permissions?.canLiveMail || adminState.currentUser?.permissions?.superadmin);
  return adminState.availableColumns.includes(key);
}

export function getActiveFiltersPayload(filtersSource = adminState.columnFilters) {
  return buildActiveFiltersPayload(filtersSource, isFilterKeyPermitted);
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
