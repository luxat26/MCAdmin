// =============================================================================
//  Win98 Admin Module: Record form builder (issue #164)
//  Pure HTML builder for #recordEditForm. Fields come from the live SSOT
//  columns (`/api/me` → `adminState.allMetaColumns`), so adding or removing a
//  field in `src/fields.js` (or a custom field) changes the modal automatically.
// =============================================================================

import { escapeHtml } from '../core/api.js';

/** Data tabs of the modal; each field lands in the tab that lists its `group`. */
export const RECORD_FORM_TABS = [
  { id: 'personal', label: '📇 1. Osobní & kontakt', groups: ['personal', 'address', 'casd', 'emergency'] },
  { id: 'event', label: '🎟️ 2. Účast & strava', groups: ['event', 'catering'] },
  { id: 'accommodation', label: '🛏️ 3. Ubytování', groups: ['accommodation'] },
  { id: 'workshops', label: '📚 4. Workshopy & skupinky', groups: ['workshops', 'groups'] },
  { id: 'finance', label: '💰 5. Finance & slevy', groups: ['finance', 'discounts', 'merch', 'volunteer'] },
  { id: 'other', label: '📝 6. Ostatní', groups: ['other'] },
];

/** Tab for fields whose group no tab lists (new groups, custom fields). */
export const FALLBACK_TAB_ID = 'other';

const LONG_OPTION_CHARS = 40;
const INPUT_TYPES = { email: 'email', tel: 'tel', date: 'date', number: 'number' };

/** DOM id of a field input. */
export function recordInputId(key) {
  return `m_${key}`;
}

/** DOM id of a data tab panel. */
export function recordPanelId(tabId) {
  return `modal-sec-${tabId}`;
}

/** Editable SSOT columns (system/readonly columns are not form fields). */
function isFormField(col) {
  return Boolean(col?.key) && !col.system && !col.readonly;
}

function tabIdForGroup(group) {
  const tab = RECORD_FORM_TABS.find((t) => t.groups.includes(group));
  return tab ? tab.id : FALLBACK_TAB_ID;
}

/**
 * Splits the permitted SSOT columns into tabs and groups (column order is kept).
 * @param {Array<object>} columns live SSOT columns
 * @param {string[]} allowedKeys columns the admin may see
 * @returns {Array<{ tab: object, groups: Array<{ group: string, fields: object[] }> }>}
 */
export function buildRecordFormModel(columns = [], allowedKeys = []) {
  const allowed = new Set(allowedKeys);
  const byTab = new Map(RECORD_FORM_TABS.map((t) => [t.id, new Map()]));
  for (const col of columns) {
    if (!isFormField(col) || !allowed.has(col.key)) continue;
    const group = col.group || 'other';
    const groups = byTab.get(tabIdForGroup(group));
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(col);
  }
  return RECORD_FORM_TABS.map((tab) => {
    const groups = byTab.get(tab.id);
    // Known groups keep the order the tab lists them in; unknown groups follow.
    const order = [...tab.groups, ...[...groups.keys()].filter((g) => !tab.groups.includes(g))];
    return {
      tab,
      groups: order.filter((g) => groups.has(g)).map((g) => ({ group: g, fields: groups.get(g) })),
    };
  });
}

function toText(value) {
  if (value === null || value === undefined) return '';
  return String(value);
}

function isChecked(value) {
  return value === true || toText(value).trim().toLowerCase() === 'ano';
}

function isWide(col) {
  if (col.type === 'textarea' || col.type === 'bool') return true;
  return col.type === 'select' && (col.options || []).some((o) => toText(o).length > LONG_OPTION_CHARS);
}

function labelText(col) {
  return `${col.label || col.key}${col.sensitive ? ' ⚠' : ''}:`;
}

/**
 * Option tags of a select with the stored value always selected, even when it is empty or not in the list.
 * @param {Array<*>} options
 * @param {*} value stored value
 * @param {{ emptyChoice?: boolean }} [opts] offer the empty choice also when a value is stored
 */
export function renderSelectOptions(options, value, { emptyChoice = true } = {}) {
  const current = toText(value).trim();
  const choices = (options || []).map(toText).filter((o) => o !== '');
  const hit = current ? choices.find((o) => o.toLowerCase() === current.toLowerCase()) : undefined;
  const optionHtml = choices.map((o) => (
    `<option value="${escapeHtml(o)}"${o === hit ? ' selected' : ''}>${escapeHtml(o)}</option>`
  ));
  // A stored value missing from the list must stay visible and selected, otherwise saving would erase it.
  if (current && hit === undefined) {
    optionHtml.push(`<option value="${escapeHtml(current)}" selected>⚠ ${escapeHtml(current)} (mimo seznam)</option>`);
  }
  if (emptyChoice || !current) optionHtml.unshift(`<option value=""${current ? '' : ' selected'}>(Nevybráno)</option>`);
  return optionHtml.join('');
}

function renderSelect(col, value, attrs) {
  return `<select class="win-select" ${attrs}>${renderSelectOptions(col.options, value)}</select>`;
}

/**
 * Renders one field (label + input) for the record modal.
 * @param {object} col SSOT column
 * @param {*} value current stored value
 * @param {{ canEdit?: boolean }} [opts]
 */
export function renderRecordField(col, value, { canEdit = true } = {}) {
  const key = escapeHtml(col.key);
  const id = escapeHtml(recordInputId(col.key));
  // No HTML `required`: a required field in a hidden tab would block submit silently and ignore
  // per-form overrides; the server validates and its errors are shown in the window.
  const attrs = `id="${id}" name="${key}"${canEdit ? '' : ' disabled'}`;
  const wide = ` style="display: flex;${isWide(col) ? ' grid-column: 1 / -1;' : ''}"`;

  if (col.type === 'bool') {
    return `<div class="form-group" data-col="${key}"${wide}><label class="win-checkbox-label">`
      + `<input type="checkbox" class="win-checkbox" ${attrs} value="Ano"${isChecked(value) ? ' checked' : ''}>`
      + `<span>${escapeHtml(col.formLabel || col.label || col.key)}</span></label></div>`;
  }

  let control;
  if (col.type === 'select') {
    control = renderSelect(col, value, attrs);
  } else {
    const max = Number(col.max) > 0 ? ` maxlength="${Number(col.max)}"` : '';
    const placeholder = col.placeholder ? ` placeholder="${escapeHtml(col.placeholder)}"` : '';
    if (col.type === 'textarea') {
      control = `<textarea class="win-textarea" ${attrs} rows="2"${max}${placeholder}>${escapeHtml(toText(value))}</textarea>`;
    } else {
      const type = INPUT_TYPES[col.type] || 'text';
      const step = type === 'number' ? ' step="any"' : '';
      control = `<input class="win-input" ${attrs} type="${type}"${step} value="${escapeHtml(toText(value))}"${max}${placeholder}>`;
    }
  }
  return `<div class="form-group" data-col="${key}"${wide}>`
    + `<label for="${id}" style="font-weight: bold; font-size: 11px;">${escapeHtml(labelText(col))}</label>${control}</div>`;
}

/**
 * Unreadable text in a number/date input reads as '' in JS, so saving it would erase the stored value.
 * @param {{ type?: string, validity?: { badInput?: boolean } }} input
 * @returns {string|null} error message, or null when the browser can read the input
 */
export function recordInputError(input) {
  if (!input?.validity?.badInput) return null;
  return input.type === 'number' ? 'Zadejte platné číslo.' : 'Neplatné datum.';
}

/**
 * Builds the tab buttons and tab panels for all data fields of the record modal.
 * @param {{ columns?: object[], allowedKeys?: string[], groupLabels?: Record<string, string>,
 *   record?: Record<string, *>, canEdit?: boolean }} params
 * @returns {{ tabsHtml: string, panelsHtml: string, fieldKeys: string[] }}
 */
export function renderRecordForm({ columns = [], allowedKeys = [], groupLabels = {}, record = {}, canEdit = true } = {}) {
  const model = buildRecordFormModel(columns, allowedKeys);
  const fieldKeys = [];
  const tabs = [];
  const panels = [];
  for (const { tab, groups } of model) {
    if (!groups.length) continue;
    tabs.push(`<button type="button" class="win-tab modal-form-data-tab" data-modaltab="${recordPanelId(tab.id)}">${escapeHtml(tab.label)}</button>`);
    const body = groups.map(({ group, fields }) => {
      fieldKeys.push(...fields.map((f) => f.key));
      const legend = groupLabels[group] || group;
      return `<fieldset class="win-fieldset" data-group="${escapeHtml(group)}" style="margin: 0 0 8px;">`
        + `<legend class="win-legend">${escapeHtml(legend)}</legend>`
        + `<div class="modal-form-grid">${fields.map((f) => renderRecordField(f, record[f.key], { canEdit })).join('')}</div>`
        + '</fieldset>';
    }).join('');
    panels.push(`<div id="${recordPanelId(tab.id)}" class="modal-form-tab-panel modal-form-data-panel" style="display: none;">${body}</div>`);
  }
  return { tabsHtml: tabs.join(''), panelsHtml: panels.join(''), fieldKeys };
}

/**
 * Keeps only the fields whose value differs from the snapshot taken right after rendering.
 * @param {Record<string, string>} initial
 * @param {Record<string, string>} current
 * @returns {Record<string, string>}
 */
export function diffRecordValues(initial = {}, current = {}) {
  const changed = {};
  for (const [key, value] of Object.entries(current)) {
    if (value !== initial[key]) changed[key] = value;
  }
  return changed;
}
