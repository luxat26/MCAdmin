// ==========================================================================
//  MCAdmin Core: Central Shared State Store (ADR-005)
// ==========================================================================

/**
 * Single centralized mutable state object shared across all Win98 Admin ES6 window modules.
 * Why: ES6 module imports are read-only bindings; storing shared state on `adminState`
 * allows any window module (`windows/*.js`) to read and mutate shared state cleanly
 * without scattering globals or circular dependencies.
 */
export const adminState = {
  currentUser: null,
  allMetaColumns: [],
  metaGroups: {},
  availableColumns: [],
  selectedColumns: [],
  currentRegistrations: [],
  currentFormId: null,
  currentEditionFormId: 1,
  fieldOptionsByForm: {},
  adminForms: [],
  currentPage: 1,
  totalPages: 1,
  currentPageSize: 50,
  currentSort: 'id',
  currentDir: 'asc',
  savedViews: [],
  currentViewId: null,
  fastCellEditActive: false,
  selectedRegistrationIds: new Set(),
  onlySelectedFilterActive: false,
  columnFilters: {},
  columnDistinctValues: {},
  lastTotalMatchedRows: 0,
  draftSelectedColumns: [],
  draftColumnFilters: {},
  columnFilterMeta: {},
  expandedFilterColKey: null,
  lastCheckedIndex: null,
  grandTotalRows: 0,
  mailTargets: null,
  kioskParticipants: [],
  kioskSummary: null,
  kioskSelectedId: null,
  kioskFilter: 'all',
  kioskSearch: '',
  kioskModes: [],
  kioskActiveView: 'list',
  kioskScanHistory: [],
  kioskSelectedModeLogs: [],
  serviceLogs: [],
  serviceLogsSummary: { totalAll: 0, errors: 0, warnings: 0, bySource: {} },
  serviceLogsSelectedId: null,
  serviceLogsLevel: 'all',
  serviceLogsSource: 'all',
  serviceLogsSearch: '',
  feedbackMyTickets: [],
  feedbackDesktopTab: 'new',
  feedbackDraftAttachments: [],
  feedbackShowResolved: false,
  serviceFeedbackTickets: [],
  serviceFeedbackSummary: { total: 0, newCount: 0, inProgressCount: 0, resolvedCount: 0, rejectedCount: 0 },
  serviceFeedbackSelectedId: null,
  serviceFeedbackStatus: 'open',
  serviceFeedbackCategory: 'all',
  serviceFeedbackSearch: '',
  userPermEdit: null,
  payments: { formId: null, overview: null, preview: null, file: null, decisions: {} }
};

/**
 * Updates one or more keys on `adminState` and returns the updated state.
 * @param {Partial<typeof adminState>} patch
 * @returns {typeof adminState}
 */
export function updateAdminState(patch = {}) {
  if (patch && typeof patch === 'object') {
    Object.assign(adminState, patch);
  }
  return adminState;
}

/**
 * Resets pagination, row selection, column filters and the active saved view when switching forms/databases.
 */
export function resetViewSelectionState() {
  adminState.currentPage = 1;
  adminState.selectedRegistrationIds.clear();
  adminState.onlySelectedFilterActive = false;
  adminState.lastCheckedIndex = null;
  adminState.columnFilters = {};
  adminState.draftColumnFilters = {};
  adminState.draftSelectedColumns = [];
  adminState.columnDistinctValues = {};
  adminState.columnFilterMeta = {};
  adminState.expandedFilterColKey = null;
  adminState.currentViewId = null;
  adminState.kioskSelectedId = null;
}

/**
 * Keys of custom questions the given form (edition) does not use (#196).
 * @param {number|string|null} [formId=adminState.currentFormId]
 * @returns {Set<string>}
 */
export function getHiddenColumnKeysForForm(formId = adminState.currentFormId) {
  const numId = Number(formId);
  const byKey = Number.isInteger(numId) && numId > 0 ? (adminState.fieldOptionsByForm?.[numId] || null) : null;
  return new Set(Object.entries(byKey || {}).filter(([, ov]) => ov?.hidden).map(([key]) => key));
}

/**
 * Permitted columns without those the selected edition hides (custom questions of other editions).
 * @returns {string[]}
 */
export function getVisibleAvailableColumns() {
  const hidden = getHiddenColumnKeysForForm();
  return adminState.availableColumns.filter((key) => !hidden.has(key));
}

/**
 * Returns column metadata with per-form `options` and `optionsFromCatalog` overrides applied
 * without mutating `adminState.allMetaColumns` in place. Custom questions of other editions are left out.
 * @param {number|string|null} [formId=adminState.currentFormId]
 * @returns {Array<object>}
 */
export function getColumnsForForm(formId = adminState.currentFormId) {
  const hidden = getHiddenColumnKeysForForm(formId);
  const cols = (Array.isArray(adminState.allMetaColumns) ? adminState.allMetaColumns : []).filter((c) => !hidden.has(c.key));
  const numId = Number(formId);
  const byKey = Number.isInteger(numId) && numId > 0
    ? (adminState.fieldOptionsByForm?.[numId] || null)
    : null;
  return cols.map((col) => {
    const ov = byKey?.[col.key];
    if (!ov) return { ...col };
    return {
      ...col,
      options: Array.isArray(ov.options) ? [...ov.options] : col.options,
      optionsFromCatalog: ov.optionsFromCatalog !== undefined ? Boolean(ov.optionsFromCatalog) : col.optionsFromCatalog,
    };
  });
}
